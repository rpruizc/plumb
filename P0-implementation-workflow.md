# P0 Implementation Workflow — Single-Task Quality Loop (Plumb MVP)

This workflow runs the implement → verify → review loop for **one P0 task at a time**.
P0 = the Plumb MVP epic (Behavioral Diff Guard). Source of truth for task definitions is `TASKS.md`; the product spec is `plumb-mvp-prd.md`.

## How to Use

1. **Set the task number below** (e.g., `P0-01`)
2. **Dispatch an agent** with this workflow file
3. The agent will run the four-step loop for that task only
4. When done, update `TASKS.md` and move to the next task

---

## Orchestration & Subagents (read this first)

This file is meant to be driven by an **agent orchestrator**. You (the orchestrator) own sequencing and state, and you **may spawn subagents** whenever it keeps context and cost clean and targeted to the task at hand.

**Spawn a subagent to:**
- Run a **single task** end-to-end (the default unit of isolation) — hand it only that task's `TASKS.md` entry, its Task Registry block, and the PRD sections it references.
- Split a **heavy task across its loop steps** — one subagent to IMPLEMENT, a fresh one to VERIFY against the fixtures, a fresh one to REVIEW — so a long implementation transcript never pollutes the verification context.
- Run a **throwaway spike** (e.g., "which sandbox runtime?") without dragging the exploration into the build context.

**Context hygiene (this is the whole point):**
- Pass each subagent the **minimum** it needs — the task entry, its refs, the specific files/dirs in scope — never the whole repo or the full history.
- Require a **compact structured report** back: files changed, test + fixture-verification results, review findings, open issues/PRD questions. You integrate the report; the subagent's raw transcript is discarded.
- Keep secrets and credentials out of subagent context.

**You (orchestrator) retain:**
- Reading `CURRENT TASK`, sequencing in dependency order, and updating `TASKS.md` checkboxes. **Subagents never mark a task done — they report; you record.**
- The decision to re-run a step when a subagent's verification fails.

**Parallelism:** independent tasks may run in parallel subagents (e.g., P0-04 input-gen and P0-06 flake-filter are largely independent). Integration gates (**P0-12, P0-13**) are sequential and run only after their dependencies are merged.

**Don't over-spawn:** a small task is fine inline. Spawn when isolation genuinely shrinks context or cost — not by reflex.

---

## Epic Definition of Done

P0 is **not** complete when the build tasks go green. P0 is complete when **the founder can install Plumb on a real GitHub repository and exercise it as an end user, with no further engineering.** The final state of this work is a **running, testable product**, not a pile of passing tests.

On completion, the founder can — in minutes — (1) stand up the service with one documented command, (2) install the GitHub App on a repo, (3) open a PR (or the seeded demo PRs) and get a correct, ranked Plumb comment, and (4) label a change Intended/Regression, see it persist, and see it suppressed on re-run.

**P0-13 is the gate that proves this. Treat the epic as open until P0-13 passes as an end-user test on a fresh repo.**

---

## CURRENT TASK

**Task ID:** `P0-01`  ← **EDIT THIS to change which task to run**

---

## Execution Instructions for Agent

When you are dispatched to work on this workflow:

1. **Read CURRENT TASK** at the top of this file to know which P0 task to implement
2. **Load the task definition** from `TASKS.md` (search for the task ID) — including its "Done when" criteria
3. **Find task-specific guidance** in the Task Registry below
4. **Read the referenced PRD sections** from `plumb-mvp-prd.md`, and **read `engineering-guidelines.md` in full** — every implementation must conform to it (repo structure, architecture, code/security/test rules)
> **If you are a subagent** spawned for a single task or a single step, honor the loop for your slice only and return a compact structured report (see *Orchestration & Subagents* above). **Never mark a task done — report; the orchestrator records.**

5. **Run the four-step loop:**

### Step 1: IMPLEMENT
- Read the task definition, all refs, and "Done when" criteria from `TASKS.md`
- Read the referenced PRD sections (FR numbers, architecture §8, UX §7) **and `engineering-guidelines.md`**
- Place code in the module dictated by the task → module map in `engineering-guidelines.md` §3; keep the functional core pure (no IO) and validate every boundary with a schema
- Implement the feature in the appropriate module
- Write unit tests per "Done when" criteria
- Run tests locally — must be green before proceeding

### Step 2: VERIFY
- **Actually run the code on real input**, not just unit tests: open the named **fixture PR(s)** (see Fixture Regimes below) against a test repo and run the analysis end-to-end where the task allows it
- Use the verification focus points from the Task Registry below
- Check edge cases manually
- **If verification fails:** fix the issue, re-run tests, verify again. Do NOT proceed to review until verification passes.

### Step 3: REVIEW
- Run `/code-review --fix` on your changes
- Address ALL findings — bugs first, then quality improvements
- **Security is first-class here** (you execute untrusted PR code): confirm no network egress, no secret/host-FS exposure, no injection via function names/inputs/markdown
- If significant issues found, re-verify after fixes

### Step 4: REPORT
- **Only if all four steps pass:** Update `TASKS.md` to mark the task `[x]` done
- Report back with a summary:
  - What you implemented
  - Verification results (which fixture regimes tested, what passed/failed, and — where relevant — the **analyzable-coverage %** and **false-positive count**)
  - Code review findings and how you addressed them
  - Any surprises or PRD issues discovered

### When to Stop and Ask
Stop and ask the user if:
- A PRD reference is unclear or a requirement is underspecified
- Verification fails repeatedly despite fixes (especially: false positives you can't drive to zero)
- Code review surfaces a major architectural or **security** issue
- A dependency is blocking

---

## Fixture Regimes (the "oracle" for this epic)

Most verification leans on a small set of fixture PRs against a fixture repo. Build these once (P0-01) and reuse:

- **`behavior_preserving`** — a pure refactor (rename, extract, reorder) that changes *no* observable behavior. **Must yield zero behavioral diffs.** This is the primary false-positive guard.
- **`planted_regression`** — a change that silently alters an edge case (e.g., empty-input now returns `0` instead of throwing). **Must be caught, clustered, and minimized to the smallest reproducing input.**
- **`nondeterministic`** — a target that reads `Date.now()` / `Math.random()`. **Must be filtered, never reported as a diff.**
- **`effectful`** — a target that hits DB/network/fs. **Must be classified `skip`, never executed.**
- **`intended_change`** — a real behavioral change a reviewer labels Intended. **After labeling, the same diff must be suppressed on re-run.**

---

## Task Registry (Reference for Verification & Review)

### P0-01 · Scaffold + GitHub App + webhook intake
**Key requirements:**
- Repo scaffold; register GitHub App; webhook receiver for `pull_request` (`opened`, `synchronize`)
- Enqueue an analysis job per PR event; post and **upsert** a single "Plumb is analyzing…" comment
- Build the fixture repo + the five fixture PRs (see Fixture Regimes)
- Implements PRD §8 (GitHub App, queue, reporter skeleton)

**Verification focus:**
- Open a real PR → webhook fires, job enqueued, placeholder comment appears
- Re-sync the PR → comment **updates, not duplicates**
- Kill the worker mid-job → job is retried/resumable

**Review focus:**
- Webhook signature verification; minimal auth scopes
- No secrets logged; idempotent comment upsert (one comment per PR, ever)

---

### P0-02 · Change detection (TS diff scoping)
**Key requirements:**
- Implement PRD §6 FR-1: parse the PR diff; identify changed/added exported functions & methods in `.ts`/`.js`
- Resolve signatures/types via the TS compiler API; emit a target list
- Mark unanalyzable changes (UI, config, generated, markdown) as `skipped` with reasons

**Verification focus:**
- Fixture PR touching one function among many files → only that function is targeted
- PR touching only config/markdown → zero targets, clean "nothing analyzable" result
- Renamed/moved function handled without crashing

**Review focus:**
- Off-by-one in diff-hunk → symbol mapping
- Correct handling of overloads, generics, default exports
- Does not choke on syntax errors in the head revision; deterministic target ordering

---

### P0-03 · Purity / analyzability classifier  ⚠️ load-bearing
**Key requirements:**
- Classify each target as `pure` / `pure-ish` (mockable boundary) / `effectful` (skip for MVP)
- Detect DB/network/fs access, global mutation, closure-over-mutable-state, **transitive** impurity via callees
- **Conservative by default: when unsure, skip.** This is the central MVP scoping bet (PRD §9, §10, Open Q#1)

**Verification focus:**
- `effectful` fixture → classified `skip` and **never executed**
- `behavior_preserving` pure fixture → classified analyzable
- **Measure analyzable-coverage % on a real partner repo** and record it — this validates the core MVP assumption

**Review focus:**
- A false-`pure` classification is the dangerous failure (executing effectful code) — verify the conservative bias holds
- Transitive impurity through callees is caught
- Skipped functions are provably never run downstream

---

### P0-04 · Input generation (type-directed + LLM edge cases)
**Key requirements:**
- Implement PRD §6 FR-2: type-directed arbitraries from TS types (fast-check style) + an LLM edge-case pass (empty/boundary/malformed)
- Deterministic seeding; bounded batch size; validate LLM-proposed inputs against the type before use

**Verification focus:**
- For `(items: Item[]) => number`, batch includes empty / single / large / boundary inputs
- Same seed → identical batch (determinism)
- The batch includes the input that triggers the `planted_regression`

**Review focus:**
- Generator terminates on recursive/union/optional types (no infinite expansion)
- Seeding is actually deterministic; LLM outputs type-checked before execution
- Cost cap on LLM calls enforced

---

### P0-05 · Sandboxed dual-execution runner
**Key requirements:**
- Implement PRD §6 FR-3 + §8: ephemeral isolated runner (container/microVM), **no network, no secrets**, CPU/mem/time limits
- Build/transpile base and head revisions; execute the target on the identical input batch
- Capture return value, thrown error (type + shape), and intercepted side-effect calls where mockable

**Verification focus:**
- Run base & head of `planted_regression` on identical inputs → results captured for both
- Infinite-loop input → killed by timeout, reported, never hangs
- Network attempt from sandbox → blocked

**Review focus:**
- **Security is paramount:** confirm no egress, no host FS, no secret exposure; resource limits enforced; clean teardown (no leaked containers)
- Base and head runs are fully isolated (no shared mutable state)

---

### P0-06 · Determinism / flake filter
**Key requirements:**
- Implement the FR-4 flake guard + PRD §9 non-determinism mitigation
- Freeze/seed `Date.now`, `Math.random`, and other nondeterminism sources in the harness
- Run base twice; any base-vs-base difference marks that input/behavior flaky → excluded from diffing

**Verification focus:**
- `nondeterministic` fixture → produces **zero** reported diffs (filtered)
- `planted_regression` (deterministic) → not filtered; its diff is retained

**Review focus:**
- Completeness of frozen sources (time, random, iteration/hash order)
- Flake detection does not suppress genuine diffs
- Double-run cost is acceptable

---

### P0-07 · Behavioral diff + cluster + minimize
**Key requirements:**
- Implement PRD §6 FR-4 / FR-5: structural compare of base vs head per input (value, error type/shape, effect trace)
- Flag differences; cluster similar diffs; shrink each cluster to a minimal reproducing input

**Verification focus:**
- `planted_regression` → diff detected, clustered, minimized to the smallest reproducing input
- `behavior_preserving` refactor → **zero diffs (primary false-positive guard)**

**Review focus:**
- Structural equality correct for nested objects, errors, and `NaN`/`undefined`/`null` distinctions
- Shrinker terminates and stays inside the analyzable/pure regime
- Clustering neither merges distinct behaviors nor splits one behavior

---

### P0-08 · Plain-English report generation
**Key requirements:**
- Implement PRD §6 FR-6: LLM turns each cluster into a one-line description + minimal input + before→after results
- Concise, accurate, strictly grounded in captured artifacts

**Verification focus:**
- On `planted_regression`, the description correctly names the condition and before/after (e.g., "When `items` is empty, returns `0` instead of throwing `EmptyCartError`")
- Hand-check the description against the actual captured results

**Review focus:**
- No hallucination beyond captured data (ground strictly in before/after artifacts)
- No leaking of sensitive input data; handles the many-cluster case without bloat

---

### P0-09 · PR comment renderer (single-comment discipline)
**Key requirements:**
- Implement PRD §6 FR-6/7 + §7: render **one ranked** PR comment per PR (upsert, never append)
- Table of changes with Intended/Regression controls; likely-regression ranked first
- Quiet "no behavioral changes in N analyzable functions" case; show "M analyzable, K skipped" for transparency

**Verification focus:**
- PR with 3 changes → single comment, ranked, controls present
- Re-sync → same comment updated, no duplicate
- No-change PR → quiet, trustworthy message with the analyzable count

**Review focus:**
- Idempotent upsert (one comment, ever); ranking logic
- Skipped-count rendered so absence of findings is trustworthy
- Markdown/injection safety from function names and input values

---

### P0-10 · Reviewer feedback capture + store
**Key requirements:**
- Implement PRD §6 FR-7 + §8 store: handle Intended/Regression callbacks
- Persist schema: `repos`, `runs`, `reported_changes`, `labels` — the seed corpus for the future invariant ledger

**Verification focus:**
- Click Intended on a change → persisted with stable function identity + minimal input + before/after
- Query the store → labels retrievable per repo/function

**Review focus:**
- **Stable change-identity key** so the same diff is re-recognizable later (required by P0-11 and the ledger)
- Schema supports the future ledger use; auth on the callback endpoint; no PII retained in stored inputs

---

### P0-11 · Noise control: confidence gating + known-intended suppression
**Key requirements:**
- Implement PRD §6 FR-8 + §9 false-positive mitigation
- Confidence score per cluster; surface only high-confidence diffs
- Suppress any diff matching a previously-labeled-`intended` change for the same function/contract

**Verification focus:**
- Re-run `intended_change` after labeling intended → that diff is **suppressed** (not re-reported)
- Low-confidence/flaky-adjacent cluster → withheld
- **Measure false-positive rate** on a real PR stream (the guardrail metric)

**Review focus:**
- Suppression keyed so it does **not** over-suppress a genuinely new regression in the same function
- A previously-intended contract that later regresses *differently* is still reported
- Confidence thresholds tunable

---

### P0-12 · Merge-gating config + end-to-end MVP stage
**Key requirements:**
- Configurable mode: comment-only (default) vs block-merge on a labeled regression
- Wire the full pipeline (P0-01 → P0-11) into one analyze-PR stage; cost controls (changed-functions only, caching, small summarizer model)
- Run end-to-end on a real design-partner repo

**Verification focus:**
- Full pipeline on a real partner PR → single ranked comment with correct diffs, within time/cost budget
- Block-mode: a labeled regression blocks merge; comment-mode: it does not
- Run twice on the same PR → the **detected behavior set is deterministic** (phrasing may vary)

**Review focus:**
- Determinism of the diff set (not the prose); cost per PR within target
- Graceful degradation: a failing stage yields a partial result + clear status, **never a crash with no comment**
- True-catch rate and false-positive rate are instrumented (PRD §11 metrics)

---

### P0-13 · End-user acceptance: installable, runnable, self-testable product  🎯 epic gate
**Key requirements:**
- **One-command bring-up** (e.g., `docker compose up`) for local/dev, plus a documented hosted-deploy path — no manual code edits required to run
- **Installable GitHub App**: the founder installs it on a fresh repo and points it at real PRs
- **Seeded demo repo** containing the five fixture PRs (see Fixture Regimes) so the product can be tried immediately with known-good/known-bad cases
- **`TRYING-IT.md` runbook**: install → open the demo PRs → read the comments → label → re-run to see suppression; accurate and copy-pasteable
- **Acceptance smoke script** that drives the happy path end-to-end and exits non-zero on failure
- This task is the **epic gate** — P0 is not done until this passes (PRD §11; Epic Definition of Done)

**Verification focus:**
- Acting as a **first-time end user on a fresh repo**: bring up → install → open a PR with a planted regression → receive a correct ranked comment within the time/cost budget
- `behavior_preserving` demo PR → quiet/no-diff; `planted_regression` demo PR → caught and minimized; `effectful` → skipped cleanly
- Label Intended → persists; re-run → suppressed. Label Regression in block-mode → merge blocked
- Run the acceptance smoke script from a clean checkout → passes

**Review focus:**
- Setup is genuinely low-friction (one command / few documented steps); nothing hardcoded that breaks on another machine
- No secrets committed; the demo repo is reproducible from scratch
- The runbook matches actual behavior (no drift); failure modes degrade gracefully with a clear message rather than a silent crash

---

## Notes

- **Verification is not optional.** Tests passing ≠ feature working. You must run the analysis on the fixture PRs (and, where the task allows, a real partner PR) and inspect the output.
- **Precision is the product.** The `behavior_preserving` and `nondeterministic` fixtures are not optional checks — a false positive here is an existential bug, not a quality nit. Drive false positives to zero before reporting done.
- **Security is first-class.** You execute untrusted PR code. Treat sandbox escape, egress, and injection as release-blocking.
- **Review catches what verification misses.** `/code-review --fix` will find bugs, security issues, and quality improvements manual testing doesn't surface.
- **Fix issues immediately.** Don't accumulate technical debt. If review finds a problem, fix it before reporting done.
- **Document surprises.** If something doesn't work as expected, note it — it may be a PRD issue (especially around the pure/effectful boundary in P0-03) or a hidden dependency.
- **Done = a product I can try, not green tests.** The epic isn't finished until **P0-13** passes as an end-user test on a fresh repo: install it, open a PR, see the comment, label it. If the founder can't exercise it as an end user in minutes, P0 is still open.
- **Use subagents to stay clean.** Prefer one subagent per task (or per loop step for heavy tasks), passed only the context it needs and returning a compact report. Keeps both context and cost targeted.
