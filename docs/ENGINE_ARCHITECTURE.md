# SportPulse Phase 0 Engine Architecture

This document describes the modular news ingestion, deduplication, synthesis, and serving architecture implemented in `src/scripts/fetchAndCluster.mjs`, `src/scripts/engine/`, and the client CDN/Firestore layer (`src/lib/firestoreService.ts`, `src/app/page.tsx`).

---

## 1. End-to-End Pipeline (`Parallel Scan + Incremental Extract -> Embed -> Judge`)

1. **Concurrent Tiered Ingestion (`sourcesRegistry.mjs` + `fetchAndCluster.mjs`):**
   - **Layer 1 & 2 Parallel Scan:** All `SOURCES_REGISTRY` RSS/Atom feeds and HTML scrapers (`ONE`, `Sport5`) run concurrently via `Promise.allSettled()`, then deduplicate URLs in priority order.
   - **Fast HTML Parsing:** Runs `JSDOM` + `@mozilla/readability` only when JSON-LD or site selectors yield `< 120` words.
2. **Timestamp Integrity & Cache (`raw_articles`):**
   - Each canonical URL is hashed (`urlHash`).
   - Previously processed URLs with `aiStatus === "done"` and matching `EXTRACTION_VERSION` (`13`) reuse cached extractions at `0` AI cost (`O(1)` AI per article) **unless `shouldBustRawCache()` detects an evolving `live` article or mutated headline/scoreline** (preventing live-blog URLs from freezing on stale `דקה 6` tickers).
   - `extractTruePublishedTimestamp()` parses JSON-LD `datePublished`, `article:published_time`, and `<time datetime>`, while `resolveArticleTimestamp()` freezes `firstSeenAt` permanently.
3. **Zero-Hardcoding Atomic Event Extraction (`extractEvent.mjs` + `geminiClient.mjs`):**
   - Contains **zero** hardcoded club rosters or player tables.
   - Structural fallback helpers determine `articleKind` (strictly constrained to `VALID_ARTICLE_KINDS`: `single_event`, `roundup_multi_event`, `feature_opinion`), `detectExplicitCompetitionBadge()` (identifying World Cup `גביע העולם`, EFL Championship `צ'מפיונשיפ`, `גביע ליברטדורס`, `MLS`, and continental UEFA tournaments over domestic names), `validateAndNormalizeCompetitionBadge()` (stripping ungrounded UCL/Europa/PL badges), `hasBasketballScoreline()` (detecting `84:73` / `126:130` basketball scores while excluding clock times, football scores, and financial ranges), `detectEventPhase()` (using Hebrew Unicode boundaries so verbs like `ניצח` cannot match inside `ניצחון`, including kickoff schedule times `01:00: ...` and `תארח`/`יארח` as `pre_match`), and `extractLiveMinute()` / `stripLiveNoiseForMatchKey()`.
   - `canonicalizeEntityKeys()` normalizes slugs and strips generic federation/club suffix drift via `ENTITY_SLUG_SUFFIX_RX` (`_national_team`, `_nt`, `_fc`, `_bc`, `_cf`, `_sc`) while filtering league/person tokens.
   - `extractArticleEventsWithGemini()` calls `callGeminiJson()` in paced (`1.2s`) **16-article batches** (with an HTTP 429 `rateLimited` circuit-breaker queuing unextracted articles into `pendingIds` instead of hammering exhausted RPM quotas) keyed by immutable `id` to dynamically extract `sport`, `gender`, `category`, `competitionBadge`, `eventPhase`, `subEventType`, `entityKeys` (`{sport}:{gender}:{club}`), `people`, `isOffTopicOrBetting`, and normalized English event fingerprints, followed by `applyArticleRoutingGuards()` and `normalizeStoryCategory()` so Israeli leagues (`ליגת העל`, `גביע המדינה`, `נבחרת ישראל`), `NBA`, `יורוליג`/`יורוקאפ`, and European/World football (including non-Israeli World Cup / European domestic leagues bounced cleanly out of `israeli-football`) route to their exact dedicated categories. Failed items enter `pending_ai` for incremental retry.
4. **Two-Stage Clustering, Roundup Suppression & Lifecycle Pruning (`clusterEngine.mjs` + `fetchAndCluster.mjs`):**
   - **Structural Gate (`canArticlesPotentiallyMerge`):** Strictly blocks merges if either article is `roundup_multi_event`, if `sport` or `gender` differs (`men !== women`), if `subEventType` isolates an off-pitch incident (`fan_violence_incident`, `injury_report` — excluding injury-recovery match recaps like `"התאושש מהפציעה"`, `off_pitch_drama`, `transfer_contract`), if publication gap exceeds 36 hours, or if normalized entity/person sets are disjoint (unless `hasStrongHeadlineOverlap()` matches without conflicting explicit numbers).
   - **Stage A (Candidate Search) & Live-Match Merge:** Dense `gemini-embedding-001` cosine similarity (or normalized atomic-event fingerprint similarity offline), plus `isSameLiveMatch()` and `hasStrongHeadlineOverlap()` so evolving minutes/scorelines and verbatim syndicated headlines deterministically shortlist together and prioritize the highest minute (`extractLiveMinute()`).
   - **Stage B (Pairwise `YES / NO` Judge):** Evaluates shortlisted candidate pairs in paced (`1.2s`) 20-pair `pairKey`-keyed chunks via `callGeminiJson()` (with an HTTP 429 `rateLimited` circuit-breaker falling back deterministically to `judgePairDeterministic()`, auto-accepting `isSameLiveMatch()` and verbatim headline syndications before shortlist capping), then runs Union-Find with anti-snowball verification, `applyClusterCapsAndOrigin` (max 8 sources, strictly max 1 article per publisher, wire syndication dedupe via `getCanonicalEditorialOrigin()`, obsolete `live`/`pre_match` pruning on finished matches), and `suppressSupersededPreMatchClusters()` (`2.5h` `MAX_LIVE_TICKER_AGE_MS` cutoff + same-match live-card deduplication).
   - **Roundup Filtering & Post-Cluster Safety Net (`determineStoryType`, `suppressRoundupDuplicateStories`, `deduplicateFinalStories`):** Excludes `roundup_multi_event` (`NBA buzz`, `"עדכוני NBA"`, `"latest news, including"`) from `"story"` (`כתבות עומק`), runs `suppressRoundupDuplicateStories()` and `deduplicateFinalStories(..., { preserveSynthesized: true })` both pre- and post-synthesis so translated Hebrew titles maintain strict 1:1 parity with Live QA Invariant #5 (`overlap >= 4 || (compatibleSub && overlap >= 3 && dice >= 0.45)`, and cross-category `overlap >= 4 && dice >= 0.65`).
5. **League-Agnostic Ranking (`rankingEngine.mjs`):**
   - `computeStoryGravity()` scores independent consensus (capped to prevent multi-source staleness lock), Tier 1 presence, editorial depth, gentle locale affinity, `<= 3h` breaking freshness boosts, and steep breaking recency decay (`38/hr`) — without static league bias.
   - `applyDiversityCap()` prevents any single category from occupying more than 3 of the top 10 default slots, slicing up to `60` curated stories.
6. **Grounded Hebrew Synthesis & Self-Healing (`synthesizeHebrew.mjs`, `geminiClient.mjs` & `validators.mjs`):**
   - Synthesizes grounded `headline`, `summary`, and `tldrBullets` in 6-story immutable-`id` batches (gated by `shouldRefreshSynthesis()`, `isStoryGrounded()` validation on cached Firestore records, and an HTTP 429 quota circuit-breaker in `callGeminiJson()` / `synthesizeClustersWithGemini()`) using context-filtered glossary terms and `verifyGroundedHebrewOutput()` (matched 1:1 to `contentParagraphs.slice(0, 6)` CDN truncation) plus final deterministic `enforceStoryGrounding()` before persistence.
   - `validateHebrewText()` detects CJK, Arabic, Cyrillic, any non-Hebrew/non-Latin Unicode letter (e.g. Thai, Devanagari, Greek), or mixed Latin/Hebrew characters glued inside a token, triggering automatic repair retries and targeted stripping via `sanitizeHebrewText()`.
7. **Single-Source-of-Truth Quality Gate, Quarantine-Before-Publish & Atomic Mirror Persistence (`feedQualityGate.mjs`):**
   - `quarantineStoriesBeforePublish()` evaluates `auditSingleStory()` and `findFeedPairwiseViolations()` (exact same shared module executed by `tests/live/feedAudit.test.mjs`) *before* Firestore / CDN persistence so up to `5` (`<= 15%`) isolated edge-case defects are quarantined with logged diagnostics instead of polluting Firestore or triggering repeated cron alerts; `evaluateQuarantineHealth()` fails CI/cron immediately if quarantined items exceed `5` or `15%`.
   - `planFirestoreSyncDeletes()` turns healthy runs (`publishableStories.length >= minFreshGuard`) into an exact 1:1 mirror of `publishableStories`, purging all superseded same-version cluster IDs (`schemaVersion: 14`) alongside expired docs via atomic `writeBatch` chunks, and persists `meta/sync.lastSyncedAt` + `quarantineSummary`.
   - `.github/workflows/refresh-cron.yml` enforces concurrency queueing and supports reliable 15-minute external `workflow_dispatch` triggers (`docs/EXTERNAL_CRON_SETUP.md`).
   - Client filters (`isFreshRealStory()`, `filterAndDedupeStories()`) enforce a `2.5h` live-ticker TTL on-device even if background syncing is delayed, `subscribeToSyncMeta()` + `formatHeaderSyncStatus()` surface amber stale indicators whenever backend sync exceeds 60 minutes, and manual refresh (`refreshStoriesFromServer()` + `summarizeFeedRefresh()`) forces `getDocsFromServer(q)` / cache-busted `?t=` CDN sync while displaying an RTL status toast (`role="status"`).
   - Exports lightweight JSON snapshots to `public/feeds/all.json` and `public/feeds/{category}.json` (`gitignored`), which `src/app/page.tsx` hydrates immediately on startup via `getStoriesFromCdnFeed()` before syncing live Firestore updates in the background.

---

## 2. Running QA Verification

- Core CI & local QA suite (`engine` + `ui` + `live`): `npm test`
- Full QA including real-browser Playwright E2E (`npm test && npm run test:e2e`): `npm run test:all`
- Engine, Multi-Run Stateful Time-Travel Simulator & Chaos Fault-Injection suite: `npm run test:engine`
- UI & Contract QA only: `npm run test:ui`
- Real-Browser Playwright E2E suite (Mobile `390×844`, Desktop `1280×800`, Clock Time-Travel `page.clock`): `npm run test:e2e`
- Real built feed audit (`out/feeds/all.json` or `FEED_AUDIT_PATH` in cron — 11 real-content invariants covering routing, badge/category consistency, zero promos, unique IDs + 1-per-publisher cap, zero duplicate cards, intra-cluster coherence, lifecycle freshness, grounding, universal script & glued-digit purity, Depth Bar/media, and live wall-clock recency): `npm run test:live`
- GitHub Actions Automation:
  - `.github/workflows/ci.yml` runs `tsc`, `test:engine`, `build`, `test:ui`, and `test:e2e` on every push/PR to `main`.
  - `.github/workflows/refresh-cron.yml` triggers at off-peak minutes (`7,27,47 * * * *`) and enforces `FEED_AUDIT_PATH=public/feeds/all.json ENFORCE_LIVE_FRESHNESS=1 npm run test:live` right after syncing.
- Live pipeline execution: `node src/scripts/fetchAndCluster.mjs`
