# TASKS.md — Plumb MVP (Epic P0)

Canonical task list. The implementation loop (`P0-implementation-workflow.md`) reads task definitions and **Done when** criteria from here. Architecture and rules are in `engineering-guidelines.md`; product spec is `plumb-mvp-prd.md`.

**Legend:** `[ ]` todo · `[~]` in progress · `[x]` done (only the orchestrator sets `[x]`, and only after the four-step loop passes).

---

## Build order (dependency waves)

Run in dependency order; parallelize within a wave via subagents where deps allow.

- **Wave 0:** P0-01
- **Wave 1** (after 01): P0-02, P0-05, P0-06 — independent; may run in parallel
- **Wave 2** (after 02): P0-03, P0-04
- **Wave 3** (after 05 + 06): P0-07
- **Wave 4** (chain): P0-08 → P0-09 → P0-10
- **Wave 5** (after 07 + 10): P0-11
- **Wave 6** (integration gate, after 02–11): P0-12
- **Wave 7** (epic gate, after 12): P0-13

Adapter-heavy tasks (P0-08 summarize, P0-09 comment) may be developed against synthetic inputs in parallel with earlier waves, but their **Done when** requires the real upstream artifact.

---

## Progress

- [ ] P0-01 Scaffold + GitHub App + webhook intake + fixtures
- [ ] P0-02 Change detection (TS diff scoping)
- [ ] P0-03 Purity / analyzability classifier ⚠️
- [ ] P0-04 Input generation (type-directed + LLM)
- [ ] P0-05 Sandboxed dual-execution runner 🔒
- [ ] P0-06 Determinism / flake filter
- [ ] P0-07 Behavioral diff + cluster + minimize
- [ ] P0-08 Plain-English report generation
- [ ] P0-09 PR comment renderer (single-comment discipline)
- [ ] P0-10 Reviewer feedback capture + store
- [ ] P0-11 Noise control: confidence + suppression
- [ ] P0-12 Merge-gating config + end-to-end stage
- [ ] P0-13 End-user acceptance (epic gate) 🎯

---

## P0-01 · Scaffold + GitHub App + webhook intake + fixtures
**Deps:** none **·** **Refs:** PRD §8 · guidelines §1–4, §16–17

Stand up the monorepo, the server (webhook intake) and worker (job consumer) skeletons, the queue, the github comment-upsert skeleton, and the fixture repo + 5 fixture PRs.

**Done when:**
- [ ] `pnpm install && pnpm build && pnpm test` are green; strict tsconfig + Biome + CI (typecheck, lint, test, dependency-cruiser) wired.
- [ ] Repo matches the structure in guidelines §3; dependency-cruiser passes (no IO in `core`, no cycles).
- [ ] GitHub App registered; server **verifies webhook signatures**; `pull_request` (opened/synchronize) enqueues a BullMQ job keyed by `repo + head_sha`.
- [ ] Worker consumes the job and **upserts a single placeholder comment**; re-sync updates it, never duplicates.
- [ ] Killing the worker mid-job → the job retries/resumes (idempotent).
- [ ] `fixtures/` contains the seeded demo repo and all five fixture PRs: `behavior_preserving`, `planted_regression`, `nondeterministic`, `effectful`, `intended_change`.

## P0-02 · Change detection (TS diff scoping)
**Deps:** P0-01 **·** **Refs:** PRD §6 FR-1 · guidelines §3 (`core/change-detection`)

Pure core: from a PR diff, identify the changed/added exported functions and resolve their types.

**Done when:**
- [ ] Produces the target list (changed/added exported functions & methods in `.ts`/`.js`) with signatures/types via the TS compiler API.
- [ ] PR touching only config/markdown → zero targets + clean "nothing analyzable" result.
- [ ] Renamed/moved/overloaded/generic functions handled; syntax errors in the head revision handled gracefully (no crash).
- [ ] Target ordering deterministic. Unit + property tests pass. Module is pure (no IO).

## P0-03 · Purity / analyzability classifier ⚠️ load-bearing
**Deps:** P0-02 **·** **Refs:** PRD §9, §10, Open Q#1 · guidelines §3 (`core/purity`)

Classify each target so only safe, deterministic functions are executed.

**Done when:**
- [ ] Classifies each target `pure` / `pure-ish` / `effectful`; **conservative — unknown ⇒ skip**.
- [ ] Detects DB/network/fs access, global mutation, closure-over-mutable-state, and **transitive** impurity via callees.
- [ ] `effectful` fixture → classified `skip` and provably never executed downstream.
- [ ] `behavior_preserving` pure fixture → `analyzable`.
- [ ] Property test: a function calling a known-effectful callee is never classified `pure`.
- [ ] Emits/logs **analyzable-coverage %** when run on a real repo.

## P0-04 · Input generation (type-directed + LLM)
**Deps:** P0-02 **·** **Refs:** PRD §6 FR-2 · guidelines §3 (`core/input-gen`), §8

**Done when:**
- [ ] Type-directed arbitraries from TS types (fast-check) **plus** an LLM edge-case pass via the `LLMPort`.
- [ ] Deterministic: same seed ⇒ identical batch.
- [ ] All generated/LLM inputs are **type-checked against the signature before use**; malformed discarded.
- [ ] Batch for `planted_regression` includes the triggering input; recursive/union/optional types terminate.
- [ ] LLM call count/cost capped and recorded.

## P0-05 · Sandboxed dual-execution runner 🔒 security-critical
**Deps:** P0-01 (integrates P0-03, P0-04) **·** **Refs:** PRD §6 FR-3, §8, §9 · guidelines §7, §12

**Done when:**
- [ ] Ephemeral hardened sandbox: **no network, read-only FS, non-root, dropped caps, seccomp**, CPU/mem/pids/wall limits; killed/discarded per run.
- [ ] Executes base & head of a target on identical inputs; captures return value, thrown error (type+shape), and effect trace as a **schema-validated** result.
- [ ] Infinite-loop input → killed by timeout, reported, never hangs.
- [ ] Security tests pass (**release-blocking**): network egress blocked, host-FS escape impossible, no secret reachable.
- [ ] Only `analyzable` (P0-03) targets are ever executed.

## P0-06 · Determinism / flake filter
**Deps:** P0-01 **·** **Refs:** PRD §6 FR-4, §9 · guidelines §7, §9

**Done when:**
- [ ] Harness freezes clock, RNG, and iteration/hash order; base is run twice; base-vs-base differences mark inputs flaky → excluded.
- [ ] `nondeterministic` fixture → **zero** reported diffs.
- [ ] `planted_regression` (deterministic) → not filtered.
- [ ] Pure over results; unit + property tests pass.

## P0-07 · Behavioral diff + cluster + minimize
**Deps:** P0-05, P0-06 **·** **Refs:** PRD §6 FR-4/FR-5 · guidelines §3 (`core/diff`, `core/cluster-minimize`)

**Done when:**
- [ ] Structural compare base vs head per input (value, error shape, effect trace) with correct `NaN`/`undefined`/`null` distinctions; clusters; shrinks to a minimal reproducing input.
- [ ] `planted_regression` → diff detected, clustered, minimized to the smallest input.
- [ ] **`behavior_preserving` → zero diffs** (property test, release-blocking — a false positive here fails the suite).
- [ ] Shrinker terminates and stays in-regime; clustering neither merges distinct nor splits single behaviors.

## P0-08 · Plain-English report generation
**Deps:** P0-07 **·** **Refs:** PRD §6 FR-6 · guidelines §8 (`llm`, `core/report`)

**Done when:**
- [ ] LLM turns each cluster into one **grounded** line + minimal input + before→after; output schema-validated; any claim unsupported by the captured artifacts is dropped.
- [ ] On `planted_regression`, the description correctly names the condition and before/after (hand-checked).
- [ ] Many-cluster case handled without bloat; small model; cost recorded; LLM outage degrades to a structured (non-prose) summary, not a failure.

## P0-09 · PR comment renderer (single-comment discipline)
**Deps:** P0-08 **·** **Refs:** PRD §6 FR-6/7, §7 · guidelines §11

**Done when:**
- [ ] Renders **one ranked** PR comment per PR (upsert, never append); likely-regression first; per-change collapsible detail + Intended/Regression controls.
- [ ] Always shows "M analyzable, K skipped"; quiet trustworthy "no behavioral changes detected" when clean.
- [ ] Re-sync → same comment updated, no duplicate.
- [ ] Markdown/injection-safe (function names, inputs, error strings escaped).

## P0-10 · Reviewer feedback capture + store
**Deps:** P0-01, P0-09 **·** **Refs:** PRD §6 FR-7, §8 · guidelines §6, §12

**Done when:**
- [ ] Store schema (`repos`, `runs`, `reported_changes`, `labels`) via Drizzle migrations.
- [ ] Intended/Regression callbacks are authenticated + authorized; labels persisted by **`change_identity`**.
- [ ] `change_identity` = stable key over {repo, normalized function identity, normalized behavioral signature}; **stability property-tested** (same behavioral change ⇒ same id across runs).
- [ ] No PII retained in stored inputs (redacted/hashed where needed).

## P0-11 · Noise control: confidence + suppression
**Deps:** P0-07, P0-10 **·** **Refs:** PRD §6 FR-8, §9 · guidelines §13

**Done when:**
- [ ] Confidence score per cluster; only high-confidence surfaced.
- [ ] A diff matching a previously-labeled-`intended` `change_identity` is suppressed.
- [ ] `intended_change` re-run after labeling → suppressed; a **different** later regression in the same function still surfaces (not over-suppressed).
- [ ] False-positive rate measured on a PR stream and logged (guardrail metric).

## P0-12 · Merge-gating config + end-to-end stage
**Deps:** P0-02…P0-11 **·** **Refs:** PRD §6, §7, §11, §12 · guidelines §13, §15–16

**Done when:**
- [ ] Full pipeline wired in the worker; config mode **comment-only (default)** vs **block-on-labeled-regression**; cost controls (changed-functions only, caching, small summarizer model).
- [ ] End-to-end on a real partner PR → single ranked comment within the time/cost budget.
- [ ] Run twice on the same PR → **identical diff set** (prose may vary).
- [ ] Block-mode blocks merge on a labeled regression; comment-mode does not.
- [ ] A failing stage → partial comment + clear status, **never a crash with no comment**. True-catch and false-positive metrics instrumented (PRD §11).

## P0-13 · End-user acceptance (epic gate) 🎯
**Deps:** P0-12 **·** **Refs:** PRD §11, workflow Epic Definition of Done · guidelines §17

**Done when:**
- [ ] `docker compose up` brings up server + worker + Postgres + Redis + sandbox in **one documented command**, no manual code edits.
- [ ] GitHub App installable on a fresh repo; demo repo + 5 fixture PRs seeded by a script.
- [ ] `TRYING-IT.md` runbook is accurate and copy-pasteable; acceptance smoke script drives the happy path and exits non-zero on failure.
- [ ] **First-time-user flow verified on a fresh repo:** install → open a planted-regression PR → correct ranked comment within budget → label Intended → suppression on re-run; `behavior_preserving` quiet; `effectful` skipped cleanly.
- [ ] **Only when this passes is Epic P0 complete.**