# SportPulse Phase 0 Engine Architecture

This document describes the modular news ingestion, deduplication, synthesis, and serving architecture implemented in `src/scripts/fetchAndCluster.mjs` and `src/scripts/engine/`.

---

## 1. End-to-End Pipeline (`Incremental + Extract -> Embed -> Judge`)

1. **Layered Ingestion (`sourcesRegistry.mjs` + scrapers):**
   - **Layer 1:** Official RSS/Atom feeds with publisher tier metadata (`tier1`, `tier2`, `opinion`) and `isPaywalled` flags.
   - **Layer 2:** HTML scrapers (`ONE`, `Sport5`) + `buildGoogleNewsRssUrl()` query helper for onboarding new clubs without brittle scraping.
2. **Timestamp Integrity & Cache (`raw_articles`):**
   - Each canonical URL is hashed (`urlHash`).
   - Previously processed URLs with `aiStatus === "done"` skip re-fetching and AI extraction (`O(1)` AI calls per article).
   - For direct HTML scrapers lacking RSS `pubDate`, `extractTruePublishedTimestamp()` parses JSON-LD `datePublished`, `article:published_time`, and `<time datetime>`, while `resolveArticleTimestamp()` locks `firstSeenAt` permanently.
3. **Context-Based Atomic Event Extraction (`extractEvent.mjs`):**
   - Zero hardcoded `person -> team` mappings (a coach moving clubs is classified purely from the current article's own context).
   - Classifies every article into `articleKind`: `single_event`, `roundup_multi_event`, or `feature_opinion`, and assigns composite keys `(sport:gender:teamId)`.
   - Failed Gemini extractions enter the `pending_ai` retry queue cleanly rather than dropping stories.
4. **Two-Stage Clustering (`clusterEngine.mjs`):**
   - **Structural Gate (`canArticlesPotentiallyMerge`):** Strictly blocks merges if either article is `roundup_multi_event`, if `sport` or `gender` differs (`men !== women`), or if publication gap exceeds 36 hours.
   - **Stage A (Candidate Search):** Dense `gemini-embedding-001` cosine similarity (or normalized atomic-event fingerprint similarity offline).
   - **Stage B (Pairwise `YES / NO` Judge):** Evaluates shortlisted candidate pairs only, rejecting distinct matches or distinct events on the same team, then runs Union-Find with anti-snowball verification and `applyClusterCapsAndOrigin` (max 8 sources, max 2 per outlet).
5. **League-Agnostic Ranking (`rankingEngine.mjs`):**
   - `computeStoryGravity()` scores independent consensus, Tier 1 presence, editorial depth, gentle locale affinity, and recency decay — without static league bias.
   - `applyDiversityCap()` prevents any single category from occupying more than 3 of the top 10 default slots.
6. **Grounded Hebrew Synthesis & Self-Healing (`synthesizeHebrew.mjs` & `validators.mjs`):**
   - Produces grounded `headline`, `summary`, and `tldrBullets` using `SPORTS_GLOSSARY_HE`.
   - `validateHebrewText()` flags CJK glyphs or mixed Latin/Hebrew characters glued inside a token, triggering automatic repair retries.
7. **Atomic Persistence & CDN Snapshots:**
   - Commits pruned `raw_articles` and `stories` (`schemaVersion: 7`) in atomic `writeBatch` chunks via HTTP long-polling (`experimentalForceLongPolling: true`).
   - Exports lightweight JSON feeds to `public/feeds/all.json` and `public/feeds/{category}.json` (`gitignored`).

---

## 2. Running QA Verification

- Full Engine + UI QA suite: `npm test`
- Engine & Golden Test Suite only: `npm run test:engine`
- UI & Contract QA only: `npm run test:ui`
- Live pipeline execution: `node src/scripts/fetchAndCluster.mjs`
