# SportPulse Agent Governance & Engineering Standards

This repository operates under **`OrchestraCore`** multi-agent governance. Every agent, subagent, and contributor MUST obey these rules and pass all 6 Quality Gates before any code reaches `main`.

---

## 1. Agent Roles & Responsibilities

| Role | Scope & Ownership | Permissions |
| :--- | :--- | :--- |
| **`orchestracore`** | Chief project coordinator & release gatekeeper. Breaks features into interface contracts, routes tasks between `engine-architect`, `ui-owner`, `qa-tester`, and `code-reviewer`, enforces all 6 Quality Gates, and approves merge to `main`. | Coordinator + `invoke_subagent` (no direct feature code edits; verifies gates) |
| **`engine-architect`** | Owns `src/scripts/` ingestion, `Incremental + Extract → Embed → Judge`, `pending_ai` queue, Hebrew validator/Glossary, `Golden Test Suite` fixtures, Firestore persistence, and CDN JSON feed generation. | Read / Write / Command |
| **`ui-owner`** | Owns `src/app/`, `src/components/`, `src/lib/` client services, RTL styling, 1-screen Onboarding (+ Skip), Implicit Personalization, Story-Safe `TL;DR` reader modal, `Spoiler Shield`, and `Smart Backfill`. | Read / Write / Command |
| **`qa-tester`** | **Mandatory Pre-Push Blocker.** Writes and executes BOTH **Engine/Infrastructure tests** (`Golden Test Suite`, Hebrew character validator, `datePublished` integrity, JSON schema contract) AND **UI/E2E tests** (Playwright / component tests for RTL rendering, Onboarding + Skip, category filtering, `TL;DR` modal, zero `MOCK_STORIES` fallback, `npm run build`). | Read / Write Tests / Command |
| **`code-reviewer`** | **Strict Read-Only Gatekeeper.** Audits `git diff main...HEAD` before any PR/merge for correctness, security, API/DB cost regressions (`O(1)` AI per article, CDN vs raw Firestore reads), interface contract compliance, and both in-code & external documentation. Must return explicit **`APPROVED`** or **`CHANGES REQUESTED`**. | Strictly Read-Only |

---

## 2. Six Mandatory Interface Quality Gates (Checkpoints)

1. **Gate 1 — Branch & Interface Contract Gate (`orchestracore` + `engine-architect` + `ui-owner`)**
   * Create a dedicated feature branch from `main` (`feat/<slug>`, `fix/<slug>`, `chore/<slug>`). **Never commit feature work directly to `main`.**
   * Agree on and freeze any changes to the shared Data Contract (`src/types/story.ts` & feed JSON schema) before implementation begins.
2. **Gate 2 — Engine ↔ Data Contract Gate (`engine-architect` → `orchestracore`)**
   * Engine output passes schema validation, `datePublished` / `firstSeenAt` checks, Hebrew/CJK validator checks, and `Golden Test Suite` (100% `MUST MERGE` and `MUST NOT MERGE` assertions).
3. **Gate 3 — Data Contract ↔ UI Gate (`ui-owner` → `orchestracore`)**
   * TypeScript check (`npx tsc --noEmit`) and static build (`npm run build`) succeed with zero errors.
   * Graceful handling for missing optional fields (`🔒` Paywall badge, `Smart Backfill`, `Spoiler Shield`, RTL alignment).
4. **Gate 4 — Mandatory QA Gate (`qa-tester` — Pre-Push Blocker)**
   * Runs the full **Engine + Infrastructure test suite** AND **UI/E2E test suite** (Playwright / UI checks) on the feature branch.
   * **Hard Rule:** Zero code is pushed to Git/remote if ANY test fails.
5. **Gate 5 — Strict Code Review & Docs Gate (`code-reviewer` — Pre-Merge Blocker)**
   * Reviews `git diff main...HEAD` against: correctness, edge cases, AI cost/rate-limit safety, security (zero leaked keys), **in-code documentation**, and **external documentation**.
   * Returns `APPROVED` or blocks merge with actionable line comments.
6. **Gate 6 — Controlled Merge & Post-Deploy Smoke Check (`orchestracore`)**
   * Only after Gates 1–5 are green, merges branch to `main`, verifies `CHANGELOG.md` & external docs are updated, and runs post-deploy smoke verification.

---

## 3. Strict Git Workflow Rules

* **Branch per Feature:** Always work on `feat/<name>`, `fix/<name>`, or `chore/<name>`.
* **No Direct Commits to `main`:** `main` is strictly release-ready and receives code only via verified merges after Gate 5 (`APPROVED`).
* **QA Before Push:** Run full Engine + UI test suites before `git push`.

---

## 4. Mandatory Documentation Policy (In-Code + External)

1. **In-Code Documentation:**
   * Every exported function, pipeline stage, data contract field, and UI hook/component MUST have a concise JSDoc comment describing inputs, outputs, and invariants.
   * Non-obvious business rules (clustering exclusions, cost caps, Hebrew sanitization, privacy/local storage rules) MUST include concise `WHY` inline comments.
2. **External Documentation:**
   * Every merged feature MUST update `CHANGELOG.md` and relevant design/architecture docs (`docs/`, `plan.md`, `product_spec.md`) in the same branch before Gate 5 review.
