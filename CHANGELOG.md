# Changelog

All notable changes to SportPulse are documented in this file.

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
