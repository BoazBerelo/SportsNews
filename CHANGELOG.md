# Changelog

All notable changes to SportPulse are documented in this file.

## [0.7.0] - 2026-12-03 (`feat/unified-quality-gate-and-429-resilience`)

### Added & Changed
- **Single-Source-of-Truth Feed Quality Gate (`src/scripts/engine/feedQualityGate.mjs`, `src/scripts/fetchAndCluster.mjs`, `tests/live/feedAudit.test.mjs`)**: Extracted all per-card and feed-wide production invariants into `feedQualityGate.mjs` (`auditSingleStory`, `findFeedPairwiseViolations`, `quarantineStoriesBeforePublish`, `evaluateQuarantineHealth`) shared directly between the pre-publish engine and the post-sync Live QA Gate. Anomalous edge-case cards (`<= 5` cards and `<= 15%`) are quarantined cleanly before reaching Firestore or CDN snapshots and reported in `meta/sync` and GitHub Job Summaries, while any systemic drop (`> 5` cards or `> 15%`), missing core category, or stale sync triggers an immediate CI/cron alert.
- **Halved Gemini API Volume & Full 429 Circuit Breakers (`src/scripts/engine/extractEvent.mjs`, `src/scripts/engine/clusterEngine.mjs`)**: Doubled Stage A `Extract` batch size (`8 -> 16` with `1.2s` pacing), increased `Judge` pacing (`600ms -> 1.2s`), and wired HTTP `429` `rateLimited` circuit breakers across both `Extract` (queuing remaining items to `pendingIds`) and `Judge` (falling back to deterministic pairing cleanly).
- **Regression Coverage & Docs (`tests/engine/validators.test.mjs`, `tests/engine/chaos.test.mjs`, `docs/ENGINE_ARCHITECTURE.md`)**: Added unit tests verifying pre-publish quarantine, systemic threshold enforcement, and Stage A / Stage B `429` short-circuiting.

## [0.6.2] - 2026-12-03 (`fix/grounding-cache-parity-and-429-guard`)

### Fixed
- **Self-Healing Grounding Cache Guard & 6-Paragraph CDN Parity (`src/scripts/engine/synthesizeHebrew.mjs`, `src/scripts/fetchAndCluster.mjs`)**: Verified existing Firestore synthesis via `isStoryGrounded()` before reusing `prev.headline`/`prev.summary`/`prev.tldrBullets` (preventing poisoned cached scorelines such as run `47058451553`'s `1:2` in `cluster-2e24e26874f7` from blocking Live QA across cron ticks), aligned `verifyGroundedHebrewOutput()` to inspect `.slice(0, 6)` content paragraphs matching `writeCdnFeeds()`, and added deterministic final `enforceStoryGrounding()` right before persistence/CDN export.
- **Gemini HTTP 429 Circuit Breaker (`src/scripts/engine/geminiClient.mjs`, `src/scripts/engine/synthesizeHebrew.mjs`)**: Surfaced `rateLimited` from `callGeminiJson()` and short-circuited cascading `GroundedRetry` / follow-up batch calls once HTTP 429 exhaustion occurs (`47031952851`).
- **Regression Tests & Docs (`tests/engine/golden.test.mjs`, `tests/engine/chaos.test.mjs`, `docs/ENGINE_ARCHITECTURE.md`)**: Added unit tests for `isStoryGrounded()` / `enforceStoryGrounding()` / `.slice(0, 6)` parity (`cluster-2e24e26874f7`) and HTTP 429 retry circuit-breaking.

## [0.6.1] - 2026-12-02 (`fix/align-dedupe-threshold-with-live-qa`)

### Fixed
- **Post-Synthesis Dedupe & Roundup Parity with Live QA (`src/scripts/fetchAndCluster.mjs`)**: Aligned `deduplicateFinalStories()` directly with Live QA Invariant #5 (`overlap >= 4 || (compatibleSub && overlap >= 3 && dice >= 0.45)`), eliminating the `0.45 <= dice < 0.55` failure gap exposed on `refresh-cron.yml` run `46952636827` (`[dice:0.46, ov:3]` Manchester United relegation duplicates), and added post-synthesis `suppressRoundupDuplicateStories()` before `deduplicateFinalStories(..., { preserveSynthesized: true })`.
- **Engine Regression Coverage (`tests/engine/validators.test.mjs`, `docs/ENGINE_ARCHITECTURE.md`)**: Added unit tests covering `ov === 3 && dice ~0.46` duplicate deduplication and post-synthesis roundup suppression.

## [0.6.0] - 2026-12-02 (`feat/multi-vertical-sources-and-sync-freshness`)

### Added & Fixed
- **Cloud-Verified Multi-Vertical Sources (`src/scripts/engine/sourcesRegistry.mjs`, `src/scripts/fetchAndCluster.mjs`, `src/scripts/engine/validators.mjs`)**: Removed `The Guardian` (`HTTP 403` on GitHub Actions Azure IPs) and low-signal `Cartilage Free Captain` digests; added cloud-verified `Walla Football` (`feed/157`), `Walla Basketball` (`feed/151`), `Walla NBA` (`feed/175`), `Walla World Football` (`feed/316`), `Eurohoops`, `Yahoo NBA`, `RealGM NBA`, `BBC European Football`, and `Marca` English football feeds; raised `Ynet` (`20`), `ONE` (`16`), and `Sport5` (`16`) fetch limits and curated pool (`45 -> 60`); filtered link-digest and promo stubs in `isOffTopicOrPromo()` and added explicit logging when RSS feeds return blocked/empty payloads.
- **Injury-Recovery Merging & Real-Time Freshness Ranking (`src/scripts/engine/extractEvent.mjs`, `src/scripts/engine/rankingEngine.mjs`)**: Prevented `detectSubEventType()` from splitting injury-recovery match recaps (e.g. `"אבדיה התאושש מהפציעה"` + `"20 נק' ו-15 ריב' לאבדיה"`) into separate cards, routed `euroleague`/`basketball` `feedHint`s cleanly, and sharpened `computeStoryGravity()` breaking-news recency decay (`38/hr` + `<= 1.5h` / `<= 3h` freshness boosts) so fresh games displace yesterday's clusters.
- **Honest Backend Sync Transparency (`meta/sync` + `src/lib/storyFilters.ts`, `src/lib/firestoreService.ts`, `src/components/Header.tsx`, `src/app/page.tsx`)**: Persisted `meta/sync.lastSyncedAt` in Firestore on every healthy engine run, subscribed via `subscribeToSyncMeta()` / `getDocFromServer(meta/sync)`, added `formatHeaderSyncStatus()`, and surfaced an amber `"סנכרון מושהה"` / `"אין סריקה חדשה עדיין"` warning whenever backend crawl age exceeds 60 minutes.
- **15-Minute External Cron Readiness (`.github/workflows/refresh-cron.yml`, `docs/EXTERNAL_CRON_SETUP.md`)**: Added non-cancelling `concurrency` group to prevent overlapping dispatches and documented exact `cron-job.org` / Cloudflare Worker `workflow_dispatch` setup so refreshes run reliably every 15 minutes 24/7.
- **QA & Docs (`tests/engine/golden.test.mjs`, `tests/engine/validators.test.mjs`, `tests/ui/ui.test.mjs`, `docs/ENGINE_ARCHITECTURE.md`)**: Added unit tests for injury-recovery merging, digest/promo blocking, freshness ranking curve, `formatHeaderSyncStatus()`, and stale backend `summarizeFeedRefresh()`.

## [0.5.8] - 2026-12-01 (`fix/hebrew-event-phase-boundaries`)

### Fixed
- **Hebrew Unicode Boundary Fix in `detectEventPhase()` (`src/scripts/engine/extractEvent.mjs`)**: Added explicit Unicode Hebrew boundaries (`(?<![\u0590-\u05ff])...(?![\u0590-\u05ff])`, permitting optional `ו`/`ש` prefixes) to result and aftermath verb matchers so past-tense verbs like `ניצח` no longer false-match inside nouns such as `ניצחון` (`"להשיג ניצחון"` on pre-match previews or `"אחרי הניצחון"` in aftermath articles), replaced broken JS `\b` on `^חי\b` with lookahead boundary `^חי(?=[\s:|\-]|$)`, and added `תארח`/`יארח` to `pre_match` cues.
- **Cron Run `46641599294` Regression & Docs (`tests/engine/golden.test.mjs`, `docs/ENGINE_ARCHITECTURE.md`)**: Added unit tests proving previews mentioning `"להשיג ניצחון"` resolve cleanly as `pre_match`, `"אחרי הניצחון"` resolves as `aftermath`, `וניצחה`/`ניצחה` resolves as `final_result`, and synced `docs/ENGINE_ARCHITECTURE.md`.

## [0.5.7] - 2026-12-01 (`fix/client-refresh-ux-and-server-fetch`)

### Fixed & Added
- **Force-Server Manual Refresh & Cache-Bust (`src/lib/firestoreService.ts`)**: Added `refreshStoriesFromServer()` bypassing Firestore's offline cache via `getDocsFromServer(q)` and falling back to a cache-busted (`?t=...`, `cache: "no-store"`) CDN `/feeds/all.json` fetch whenever Firestore is unreachable or slow.
- **Actionable Refresh Feedback Toast & Header Status Sync (`src/lib/storyFilters.ts`, `src/app/page.tsx`, `src/components/Header.tsx`)**: Added pure `summarizeFeedRefresh()` helper reporting exact new/updated story counts (`"נוספה כתבה חדשה אחת"`, `"נוספו X כתבות חדשות"`, `"עודכנו X כתבות"`), `"הפיד כבר מעודכן · נבדק ב־HH:MM"`, or an offline error banner in a dismissible floating RTL pill (`role="status"`), alongside `"בודק עדכונים..."` / `"נבדק עכשיו · מסונכרן"` header status updates, `aria-busy` spinner state, immediate relative clock tick, and smooth scroll-to-top.
- **UI & Playwright E2E Refresh Coverage (`tests/ui/ui.test.mjs`, `tests/e2e/app.e2e.test.mjs`, `docs/ENGINE_ARCHITECTURE.md`)**: Added unit tests covering all 5 `summarizeFeedRefresh()` states and Playwright E2E Scenario #7 verifying cache-busted `?t=` fetch, unchanged/new/offline toast flows, and zero mobile horizontal overflow.

## [0.5.6] - 2026-12-01 (`fix/cron-dedupe-and-sport-routing`)

### Fixed
- **Duplicate Roundup & Verbatim Single-Event Card Prevention (`src/scripts/fetchAndCluster.mjs`, `src/scripts/engine/clusterEngine.mjs`)**: Upgraded `suppressRoundupDuplicateStories()` to deduplicate overlapping same-category `roundup_multi_event` cards, added `deduplicateFinalStories()` as a post-cluster safety net merging/removing escaping duplicate headlines (aligned with Live QA Invariant 5 cross-category threshold `overlap >= 4 && dice >= 0.65`, with numeric-conflict guards so distinct matchday/score numbers stay separate), canonicalized `_national_team`/`_nt`/`_fc`/`_bc`/`_cf`/`_sc` entity slug suffixes in `canonicalizeEntityKeys()`, and added `hasStrongHeadlineOverlap()` so entity-slug drift across Gemini extraction batches cannot split verbatim duplicate cards.
- **Basketball Scoreline & Gemini Category Wiring Fix (`src/scripts/fetchAndCluster.mjs`, `src/scripts/engine/extractEvent.mjs`, `docs/ENGINE_ARCHITECTURE.md`)**: Fixed missing `if (aiExt.category) art.category = aiExt.category;` assignment in `fetchAndCluster.mjs` with shared `applyArticleRoutingGuards()`, added `hasBasketballScoreline()` structural detection (`84:73`, `126:130`, excluding 24h kickoff times, football scores, and financial ranges), hardened `normalizeStoryCategory()` so `sport === "basketball"` can never remain in football categories and non-Israeli World Cup / European leagues (`גביע העולם`, `פרמייר ליג`, `צ'מפיונשיפ`, `הגביע האנגלי`) redirect cleanly out of `israeli-football` into `uefa-tournaments`, bumped `EXTRACTION_VERSION = 12`, and updated `docs/ENGINE_ARCHITECTURE.md`.
- **Cron Failure Regression & Live Audit Hardening (`tests/engine/golden.test.mjs`, `tests/engine/validators.test.mjs`, `tests/live/feedAudit.test.mjs`)**: Added regression tests covering run `46535631883`'s exact defects and strengthened Live QA Invariants 2 and 5 to flag basketball scorelines inside football categories, foreign World Cup leaks into `israeli-football`, and cross-category duplicate cards while avoiding false positives on legitimate NBA articles quoting `"football rules"`.

## [0.5.5] - 2026-11-30 (`fix/ci-node24-and-clean-checkout`)

### Fixed
- **GitHub Actions Node 24 LTS & Clean-Checkout Guard (`.github/workflows/ci.yml`, `.github/workflows/refresh-cron.yml`, `tests/ui/ui.test.mjs`)**: Upgraded both GitHub Actions workflows from Node 20 to Node 24 LTS so `node --test` natively executes `.ts` imports (`ERR_UNKNOWN_FILE_EXTENSION` fix), and guarded the `out/feeds/all.json` disk check with `!process.env.CI` (keeping local/pre-deploy checks strict while allowing clean CI checkouts where `/public/feeds/*.json` is gitignored).

## [0.5.4] - 2026-11-30 (`feat/comprehensive-5-layer-qa-and-e2e`)

### Added & Fixed
- **Hebrew-Only Feed Cards & Startup Race Fix (`src/components/StoryCard.tsx`, `src/app/page.tsx`)**: Suppressed raw untranslated English/foreign headline and excerpt blocks inside multi-source feed cards (`sourceLang === "en" | "es"`), replacing them with a concise Hebrew summary link while preserving full source articles inside `StoryDetailModal`; also fixed the startup race caught by Playwright E2E where an early empty/offline Firestore snapshot could cancel valid `/feeds/all.json` CDN hydration (`receivedNonEmptyRealtimeSync` + `cdnResolved`).
- **Glued Digit+Hebrew Guard & Syndication Honesty (`src/scripts/engine/validators.mjs`, `src/scripts/engine/clusterEngine.mjs`)**: Added `GLUED_DIGIT_HEBREW_REGEX` (`\d[\u0590-\u05ff]{2,}`) to `validateHebrewText()` + `sanitizeHebrewText()` (fixing missing-space typos like `"500ערי"` -> `"500 ערי"`), and added `getCanonicalEditorialOrigin()` in `applyClusterCapsAndOrigin()` so wire-syndicated duplicates (e.g., `author: "מערכת ONE"` on Ynet alongside `ONE`) do not double-count `independentSourceCount`.
- **Layer 1 — Real-Browser Playwright E2E Suite (`tests/e2e/app.e2e.test.mjs`, `package.json`)**: Added `npm run test:e2e` driving Chromium/Chrome over the real built Next.js app across Mobile (`390×844`) and Desktop (`1280×800`), asserting anchored bottom Onboarding geometry, zero horizontal overflow, zero raw English card prose, image load & `object-top` framing, category/deep/saved/theme/modal flows, and Playwright browser clock time-travel (`T0 -> +4h -> +73h`).
- **Layer 2 & 3 — Multi-Run Time-Travel Simulator & Chaos Suite (`tests/engine/lifecycleSimulator.test.mjs`, `tests/engine/chaos.test.mjs`)**: Added 5-tick stateful pipeline simulation (`pre_match -> live URL mutation -> minute 59/60 merge -> final result supersession -> total RSS outage -> expired ticker cleanup`) and `fetch`-mocked chaos tests (`HTTP 503/404`, broken JSON, partial out-of-order `extract` batches, ghost-club & typo self-healing).
- **Layer 4 — Post-Cron Live Quality Gate & Full CI (`tests/live/feedAudit.test.mjs`, `.github/workflows/ci.yml`, `.github/workflows/refresh-cron.yml`)**: Upgraded `test:live` to **11 invariants** (supporting `FEED_AUDIT_PATH` and `ENFORCE_LIVE_FRESHNESS=1` post-cron real-clock verification) and added automated CI running TypeScript, Engine/Simulator/Chaos, Build, UI, and Playwright E2E on every push and PR.

## [0.5.3] - 2026-11-30 (`fix/live-ticker-staleness-and-dedupe`)

### Fixed
- **Live Match Ticker Deduplication & Highest-Minute Priority (`src/scripts/engine/extractEvent.mjs`, `src/scripts/engine/clusterEngine.mjs`)**: Added `extractLiveMinute()`, `stripLiveNoiseForMatchKey()`, and `isSameLiveMatch()` so evolving live updates for the same match (e.g. `דקה 59: 4:1` + `דקה 60: 3:1`) deterministically merge into a single cluster led by the highest-minute update, and `suppressSupersededPreMatchClusters()` tightens live expiry to `2.5h` (`MAX_LIVE_TICKER_AGE_MS`) while deduplicating surviving same-match live cards.
- **Live-Blog URL Cache Busting & Enum/Schedule Guards (`src/scripts/fetchAndCluster.mjs`, `src/scripts/engine/extractEvent.mjs`, `src/scripts/engine/validators.mjs`)**: Added `shouldBustRawCache()` so cached `live` or headline-mutating URLs re-fetch and re-extract cleanly instead of freezing stale tickers; validated `VALID_ARTICLE_KINDS` in both Gemini mapping (`mapExtractionBatchItems`) and `validateStoryContract()`; detected leading kickoff times (`01:00: ...`) as `pre_match`; bumped `SCHEMA_VERSION = 14`, `EXTRACTION_VERSION = 11`, and `STORIES_CACHE_KEY = "sportpulse_cached_stories_v14"`.
- **Client-Side 2.5h Live Expiry & Dynamic Relative Timestamps (`src/lib/storyFilters.ts`, `src/lib/firestoreService.ts`, `src/components/StoryCard.tsx`, `src/app/page.tsx`)**: Added `isLiveTickerStory()` + `MAX_LIVE_TICKER_AGE_MS` enforcement in both `isFreshRealStory()` and Firestore ingestion, plus hydration-safe `formatRelativeHebrewTime()` ticking every 60 seconds so cards and header freshness never freeze stale `"לפני 10 דק׳"` / `"עודכן עכשיו מסונכרן"` labels hours later.
- **Off-Peak Cron Staggering (`.github/workflows/refresh-cron.yml`)**: Moved scheduled syncs from `*/30 * * * *` to `7,27,47 * * * *` to avoid GitHub Actions `:00/:30` throttling during evening matches.

## [0.5.2] - 2026-11-29 (`feat/content-qa-coverage-and-badge-guards`)

### Fixed & Hardened
- **Grounded Competition Badges & Israeli/NBA Category Routing (`src/scripts/engine/extractEvent.mjs`, `src/scripts/engine/validators.mjs`, `src/scripts/fetchAndCluster.mjs`)**: Added `validateAndNormalizeCompetitionBadge()` (expanding `detectExplicitCompetitionBadge()` to detect World Cup `גביע העולם`, EFL Championship `צ'מפיונשיפ`, `גביע ליברטדורס`, and `MLS`, and rejecting hallucinated UCL/Europa badges absent from source text), extended `normalizeStoryCategory()` to keep Israeli football (`ליגת העל`, `גביע המדינה`, `נבחרת ישראל`) out of `uefa-tournaments` and route `NBA` / Euroleague items properly, upgraded `validateHebrewText()` / `sanitizeHebrewText()` with a universal non-Hebrew/non-Latin Unicode letter check (catching stray Thai/Greek/Indic letters in addition to CJK/Arabic/Cyrillic), and detected inline `"שידור חי"` as `"live"` phase.
- **No Roundups in Deep Tab & Duplicate Roundup Suppression (`src/scripts/fetchAndCluster.mjs`, `src/scripts/engine/extractEvent.mjs`)**: Excluded `roundup_multi_event` (`NBA buzz` / `"עדכוני NBA"` / `"latest news, including"`) from `"story"` (`כתבות עומק`) in `determineStoryType()`, prevented Gemini opinion labels from overwriting structural roundup detection, added `suppressRoundupDuplicateStories()` to drop roundup duplicates when a dedicated single-event story covers the same topic, and bumped `SCHEMA_VERSION = 13`, `EXTRACTION_VERSION = 10`, and `STORIES_CACHE_KEY = "sportpulse_cached_stories_v13"`.
- **10-Invariant Live Production Content QA Gate (`tests/live/feedAudit.test.mjs`, `tests/engine/golden.test.mjs`, `tests/engine/validators.test.mjs`)**: Expanded `npm run test:live` from 4 checks to 10 full real-content invariants covering World Football routing, badge/category consistency (forbidding Israeli football under World Football or `NBA` under `global-stories`), zero betting promos, unique IDs + 1-per-publisher cap, zero unmerged homepage duplicate cards, intra-cluster coherence, lifecycle consistency, full TL;DR/headline/summary factual grounding, universal script purity, and depth/media integrity.

## [0.5.1] - 2026-11-29 (`fix/world-football-routing-and-live-qa`)

### Fixed
- **World & European Football Routing (`src/scripts/engine/extractEvent.mjs`, `src/scripts/fetchAndCluster.mjs`)**: Added `normalizeStoryCategory()` and clarified Gemini extraction rules so all Premier League, La Liga, Serie A, Bundesliga, UCL/Europa/Conference League, and non-Tottenham/non-Israeli world football routes strictly to `"uefa-tournaments"` (`כדורגל אירופי ועולמי`) instead of `"global-stories"`, eliminating empty World Football filter results.
- **Strict 1 Article Per Publisher (`src/scripts/engine/clusterEngine.mjs`)**: Tightened `applyClusterCapsAndOrigin()` `maxPerSource` from `2` to `1` so duplicate pills from the same publisher (e.g. `2x Ynet ספורט` or `2x וואלה!`) never appear inside one story card.
- **Fan Violence Sub-Event Cue & Arabic/Cyrillic Script Guard (`src/scripts/engine/extractEvent.mjs`, `src/scripts/engine/validators.mjs`)**: Added `"תקפו"`/`"תקיפה"` to `detectSubEventType()` and expanded `validateHebrewText()` / `sanitizeHebrewText()` to catch and strip Arabic (`\u0600-\u06ff`) and Cyrillic (`\u0400-\u04ff`) character leaks.
- **Real-Data Production QA Gate (`tests/live/feedAudit.test.mjs`, `package.json`)**: Added `npm run test:live` (wired into `npm test`) auditing real built `out/feeds/all.json` across routing, publisher uniqueness, script purity, lifecycle freshness, grounding, and raised 800-word depth thresholds; bumped `SCHEMA_VERSION = 12`, `EXTRACTION_VERSION = 8`, and `STORIES_CACHE_KEY = "sportpulse_cached_stories_v12"`.

## [0.5.0] - 2026-11-29 (`feat/engine-v2-lifecycle-and-grounding`)

### Engine V2 Overhaul (Event Lifecycle, Sub-Event Split, Grounding Guard & Depth Bar)
- **Event Lifecycle State Machine (`pre_match -> live -> final_result -> aftermath`)**: Added `detectEventPhase()` in `src/scripts/engine/extractEvent.mjs` and lifecycle ordering + stale pruning in `applyClusterCapsAndOrigin()` and `suppressSupersededPreMatchClusters()` (`src/scripts/engine/clusterEngine.mjs`). Final scoreline articles now prune obsolete `"חי"` / `"מחצית"` tickers and `"באה לטיול"` pre-match previews and win the cluster headline over vague clickbait quotes (`isVagueHeadline`).
- **Incident & Sub-Event Separation (`fan_violence_incident`, `injury_report`, `off_pitch_drama`, `transfer_contract`)**: Added `detectSubEventType()` and structural separation in `canArticlesPotentiallyMerge()` so bus rock-throwing, player injuries, or off-pitch coach disputes form dedicated stories rather than collapsing into match recaps.
- **Grounded Entity & Scoreline Verifier (`src/scripts/engine/synthesizeHebrew.mjs`, `src/scripts/engine/geminiClient.mjs`)**:
  - Upgraded synthesis cascade to `SYNTHESIS_GEMINI_MODELS` (`gemini-3.5-flash-lite` -> `gemini-flash-lite-latest` -> `gemini-flash-latest`), switched synthesis batches to immutable story `id`s (`BATCH_SIZE = 6`), filtered `SPORTS_GLOSSARY_HE` dynamically per batch context, and preserved clear existing Hebrew headlines conservatively.
  - Added deterministic `verifyGroundedHebrewOutput()` checking every synthesized scoreline and blocking ghost-club hallucinations (e.g. injecting Tottenham into Man Utd vs Brentford), with targeted retry and Hebrew-only summary fallback.
- **Raised Depth Bar & `"מבזקים"` Default UI (`src/scripts/fetchAndCluster.mjs`, `src/app/page.tsx`, `src/components/BottomNav.tsx`, `src/lib/storyFilters.ts`)**:
  - Raised `determineStoryType()` threshold to `>= 800` words / `7+` paragraphs (or explicit editorials `>= 650` words / `6+` paragraphs), keeping live tickers, previews, and routine match reports in `"breaking"`, and bumped `SCHEMA_VERSION = 11`, `EXTRACTION_VERSION = 7`, and `STORIES_CACHE_KEY = "sportpulse_cached_stories_v11"`.
  - Removed `"כל הפיד"` / `"הכל כולל מבזקים"`, defaulting `FeedTab` to `"breaking"` (`מבזקים`) alongside `"כתבות עומק"` and `"שמורים"`.

## [0.4.1] - 2026-11-28 (`fix/ios-onboarding-and-clustering`)

### Fixed
- **iOS Safari Onboarding Layout (`src/components/OnboardingOverlay.tsx`)**: Refactored the overlay into a non-scrolling `h-[100dvh]` flex column with `env(safe-area-inset-top)` header, `flex-1 min-h-0 overflow-y-auto` body, and `env(safe-area-inset-bottom)` footer CTA, eliminating the nested `fixed bottom-0` inside a blurred container that trapped the CTA mid-screen on iOS Safari.
- **Unnecessary "Tier 1" Badges (`src/components/StoryCard.tsx`, `src/components/StoryDetailModal.tsx`)**: Removed `"Tier 1"` and generic `"מקור ספורט"` pills from cards and the reader modal while keeping source verification (`אומת ב-... מקורות`) and paywall (`🔒 למנויים`) indicators.
- **`pending_ai` Poisoning & Offline Hebrew Clustering (`src/scripts/engine/extractEvent.mjs`, `src/scripts/engine/clusterEngine.mjs`, `src/scripts/fetchAndCluster.mjs`)**:
  - Fixed `extractArticleEventsWithGemini()` returning an empty `pendingIds` when `!apiKey`, which previously caused `fetchAndCluster.mjs` to mark unextracted Firestore `raw_articles` as `aiStatus: "done"` with empty entities.
  - Added zero-hardcoding `extractNormalizedContentTokens()` preserving Hebrew and Latin tokens with morphological prefix normalization for offline `extractEventDeterministic()` and `tokenizeFingerprint()`.
  - Lowered offline candidate similarity floor (`Math.min(0.32, threshold * 0.48)`), keyed Gemini extraction batches by immutable string `id` (`BATCH_SIZE = 8`, `mapExtractionBatchItems`) and Judge verdicts by immutable `pairKey` (`CHUNK_SIZE = 20`, `mapJudgeVerdicts`) to eliminate cross-article batch index drift, and enforced universal `canArticlesPotentiallyMerge()` guards (rejecting disjoint extracted clubs/people and separating `FINANCIAL_OFFPITCH_RX` bonus/contract stories from game recaps).
  - Bumped `SCHEMA_VERSION = 10`, `EXTRACTION_VERSION = 6`, and client `STORIES_CACHE_KEY` to `sportpulse_cached_stories_v10`.

## [0.4.0] - 2026-11-28 (`feat/phase1-liquid-glass-onboarding`)

### Added & Redesigned (Phase 1 — Liquid Glass Bento Dual-Theme & Personalization)
- **Liquid Glass Bento Dual-Theme (`globals.css`, `layout.tsx`, `tailwind.config.ts`, components):** Implemented Midnight Dark (`#0F172A -> #1E293B`) and Warm Editorial Light (`#FAF8F5`) themes with a pre-hydration theme bootstrap script and instant `☀️ / 🌙` toggles in `Header`, `OnboardingOverlay`, and `StoryDetailModal`.
- **1-Screen Onboarding + Free-Text Watchlist (`OnboardingOverlay.tsx`, `entityCatalog.ts`):** Added a 10-second Liquid Glass Bento onboarding modal with Hebrew/English alias search (`בארסה`, `ספרס`, `אבדיה`), custom free-text Keyword Watchlist tracking, and a clear `"דלג — הראה לי את המיטב"` button.
- **On-Device Implicit Learning, Smart Backfill, Noise Filter & Spoiler Shield (`personalization.ts`, `BentoPulseRow.tsx`, `page.tsx`):**
  - Added top asymmetric Bento row with Daily Pulse text digest, `"עריכת קבוצות"`, `מגן ספוילרים (12 שע׳)` toggle, and a non-intrusive `"לקבע למעלה?"` suggestion card (`>= 6` decayed weekly points, 30-day dismissal snooze, `>= 15s` dwell / `+4` save/click tracking).
  - Added `"עוד כותרות מרכזיות היום"` **Smart Backfill** divider so followers of a single club never see an empty screen.
  - Added feed Noise Filter toggle (`הכל כולל מבזקים` vs `מאומתים ועומק בלבד`).
- **Store-Safe TL;DR Reader & Error Reporting (`StoryCard.tsx`, `StoryDetailModal.tsx`):** Added factual credibility pills (`Tier 1 • אומת ב-X מקורות`, `🔒 למנויים`), prominent grounded `השורה התחתונה (TL;DR)` bullets, source perspectives, and an inline `דווח על טעות באיחוד/תגית` feedback control.
- **UI & Unit QA (`tests/ui/ui.test.mjs`):** Added 5 Phase 1 test suites covering catalog alias search, Smart Backfill, Noise Filter, implicit learning decay/snooze, Spoiler Shield, and UI contracts (`43/43` total `npm test` passing).

## [0.3.0] - 2026-11-26 (`fix/engine-dehardcode-atomic-sync`)

### Changed & Fixed
- **Zero-Hardcoding Event Extraction (`src/scripts/engine/extractEvent.mjs`):** Removed all hardcoded team rosters (`CLUB_ENTITIES`), player tables (`PLAYER_EN_MAP`), and person/city aliases. `extractEventDeterministic()` now classifies strictly from generic structural sport/competition/scoreboard cues, while `extractArticleEventsWithGemini()` dynamically extracts `entityKeys`, `people`, `competitionBadge`, `category`, `isOffTopicOrBetting`, and English event fingerprints from article text.
- **Shared Resilient Gemini Client (`src/scripts/engine/geminiClient.mjs`):** Unified `callGeminiJson()` across Extract (`12`/batch), Judge (`40`/batch), and Synthesize (`12`/batch) with jittered backoff retries on transient `429`/`503` errors, immediate skipping on `400`/`404`, and redacted warning logs (zero URLs or API keys logged).
- **Parallel Ingestion & Atomic Firestore Mirror Sync (`src/scripts/fetchAndCluster.mjs`):** Parallelized all 14 RSS/scraper scans via `Promise.allSettled()`, skipped redundant `JSDOM`/`Readability` when `>= 120` words are already extracted, added `planFirestoreSyncDeletes()` to delete superseded same-version zombie duplicates on healthy runs (outage-guarded by `minFreshGuard`), and bumped `SCHEMA_VERSION = 9` / `EXTRACTION_VERSION = 4`.
- **Instant CDN-First Startup & Non-Blocking Listener (`src/app/page.tsx`, `src/lib/firestoreService.ts`, `src/lib/firebase.ts`):** Added `getStoriesFromCdnFeed()` hydrating `/feeds/all.json` immediately on load, defensive `id`/`originalUrl` deduplication, `onError` + 6s failsafe loading timeout, `v9` localStorage cache key, and `experimentalAutoDetectLongPolling: true`.
- **QA & Docs (`tests/`, `docs/ENGINE_ARCHITECTURE.md`):** Rebuilt Golden tests cleanly around zero-hardcoding structural extractors (`31` engine + `7` UI = `38/38` passing), added unit tests for `planFirestoreSyncDeletes()` and CDN-first startup guards, and updated architecture docs.

## [0.2.1] - 2026-11-26 (`fix/phase0-live-qa-fixes`)

### Fixed
- **Hero Image Top-Bias Framing (`StoryCard.tsx`, `StoryDetailModal.tsx`):** Added `object-top` to hero `<img>` containers so portrait-oriented player and coach photos never crop heads at the top edge.
- **Israeli Betting Odds Filtering (`validators.mjs`):** Expanded `PROMO_OR_NOISE_PATTERNS` to block Winner/Toto odds filler (`"היחס לניצחון"`, `"כל היחסים בפנים"`, `"בווינר:"`, `"במועצה רואים"`, etc.) at ingestion.
- **Competition Badge Priority (`extractEvent.mjs`, `fetchAndCluster.mjs`):** Added `detectExplicitCompetitionBadge()` so explicit continental tournament cues (`"ליגת האלופות"`, `"הליגה האירופית"`, `"קונפרנס ליג"`) always override a club's default domestic league badge (`פרמייר ליג`, `לה ליגה`) and added `"man united"` club aliases.
- **NBA Player Disambiguation & Clustering (`extractEvent.mjs`, `clusterEngine.mjs`):** Added Shaquille O'Neal, Charles Barkley, LeBron James, Kevin Durant, Mauricio Pochettino, and Israeli Premier League clubs; added `canonicalizeEntityKeys()` to strip generic league/player slugs from `entityKeys`; disambiguated Hebrew `"דני"`/`"שאק"` references to Deni Avdija while isolating Deni Wolf (Brooklyn Nets) and Yotam Hanochi's Eurobasket coverage; fixed `"באזר"` substring collision with `"באזרבייג'אן"` and thousands-comma splitting on `"33,000"` in `detectArticleKind()`.
- **Batch Hebrew Synthesis & Incremental Milestone Caching (`synthesizeHebrew.mjs`, `fetchAndCluster.mjs`):** Chunked `synthesizeClustersWithGemini()` into 15-story paced batches to eliminate single-shot timeouts on English headlines, restored the working Gemini cascade, wired `shouldRefreshSynthesis()` against Firestore `stories` prior to synthesis, and bumped `SCHEMA_VERSION` to `8` (`EXTRACTION_VERSION = 3`).
- **QA & Glossary (`tests/engine/golden.test.mjs`, `tests/ui/ui.test.mjs`, `sourcesRegistry.mjs`):** Expanded `SPORTS_GLOSSARY_HE` and added 8 new regression assertions across Engine (`28/28`) and UI (`6/6`) suites.

## [0.2.0] - 2026-11-26 (`feat/phase0-core-engine`)

### Added
- **OrchestraCore 6-Gate Governance (`AGENTS.md`):** Established branch-per-feature rules, `engine-architect`, `ui-owner`, mandatory pre-push `qa-tester` (Engine + UI), and read-only `code-reviewer` merge gatekeeping.
- **Modular Core Engine (`src/scripts/engine/`):**
  - `sourcesRegistry.mjs`: Tiered RSS/Atom registry, paywall metadata flags, dynamic Google News RSS builder, and `SPORTS_GLOSSARY_HE`.
  - `validators.mjs`: Hebrew/CJK/mixed-script corruption detector (`validateHebrewText`), HTML `datePublished` extractor (`extractTruePublishedTimestamp`), frozen `firstSeenAt` lock (`resolveArticleTimestamp`), off-topic/promo rejection, and v7 story schema validator.
  - `extractEvent.mjs`: Pure context-based event extractor (`extractEventDeterministic` & `extractArticleEventsWithGemini`) with zero hardcoded `person -> team` rules, roundup detection (`roundup_multi_event`), and composite entity keys `(sport:gender:teamId)`.
  - `clusterEngine.mjs`: Two-stage `Embed -> Pairwise YES/NO Judge` pipeline enforcing hard structural isolation (blocking roundups, cross-sport, and men/women merges), cluster size caps (max 8 sources, max 2 per outlet), origin tracking (`originSourceName`), and `1 -> 2 -> 4 -> 8` synthesis refresh gating.
  - `rankingEngine.mjs`: League-agnostic `Universal Story Gravity` scoring and top-10 `Diversity Cap` (max 3 per category).
  - `synthesizeHebrew.mjs`: Grounded-only Hebrew `TL;DR` synthesis with self-healing regex repair retry.
- **Incremental `raw_articles` Cache & `pending_ai` Queue (`fetchAndCluster.mjs`):** Guarantees O(1) AI processing per article, retries transient 503/429 responses cleanly, writes atomic `writeBatch` updates (`schemaVersion: 7`), and exports CDN-ready JSON snapshots to `public/feeds/`.
- **v7 Data Contract & Client Filter Helpers (`src/types/story.ts`, `src/lib/storyFilters.ts`, `src/lib/firestoreService.ts`):** Extracted testable client filtering/freshness guards and mapped all optional v7 story fields safely.
- **Mandatory Engine + UI QA Suites (`tests/engine/`, `tests/ui/`):** Added `Golden Test Suite`, validator/ranking unit tests, `jsdom` + static-export UI integrity checks, and zero `MOCK_STORIES` regression assertions (`npm test`).

## [0.1.0] - 2026-11-22
- Initial Next.js 15 PWA on Firebase Hosting (`sports-news-pulse-2026.web.app`), Firestore long-polling batch persistence (`schemaVersion: 6`), 3-day/12h retention policy, and removal of `MOCK_STORIES` fallback.
