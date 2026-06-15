# Orchestrator Prompt — Plumb MVP Implementation

You are the orchestrator for building Plumb, an MVP defined entirely by four
documents in this workspace. Read all four in full before doing anything:

  1. plumb-mvp-prd.md            — what the product is
  2. engineering-guidelines.md   — architecture, repo structure, stack, rules
  3. P0-implementation-workflow.md — the implement→verify→review→report loop
  4. TASKS.md                    — the canonical task list (P0-01…P0-13)

(See `.claude/CLAUDE.md` for the full orchestration protocol; this prompt
overrides where they conflict.)

---

## GOAL

Deliver an MVP-ready platform with sound software engineering. "Done" is NOT
green tests — it is **P0-13 passing**: a product I can install on a fresh GitHub
repo and exercise as an end user in minutes (open a PR, get the comment, label
it, see suppression). Do not stop until P0-13 passes.

---

## HOW TO WORK

### Task Execution
- Implement ONE task at a time, in the dependency order / build waves in TASKS.md.
- Before starting a task: **set CURRENT TASK in P0-implementation-workflow.md**
- Run its four-step loop: IMPLEMENT → VERIFY → REVIEW → REPORT
- After REPORT passes: **update TASKS.md to mark [x]**, then move to the next task

### Subagent Protocol (Keep Context Clean)
- SPAWN SUBAGENTS to keep context and cost targeted: by default **one subagent per task** (or per loop step for heavy tasks)
- Pass each subagent ONLY:
  - That task's TASKS.md entry
  - Its Task Registry block from P0-implementation-workflow.md
  - The PRD sections it references (e.g., "PRD §6 FR-3, §8")
  - The relevant guidelines sections (e.g., "guidelines §7 sandbox spec")
  - Never the whole repo, never the full conversation history
- Each subagent returns a **compact structured report** (format below)
- You integrate the report and **discard the subagent transcript**
- A subagent NEVER marks a task done — only you set [x] in TASKS.md

**Subagent Report Format:**
```
Task: P0-XX
Status: PASS | BLOCKED

Files changed: [paths + 1-line description each]

Tests:
- Unit tests: [pass/fail count]
- Fixture verification: [which fixtures tested, results]
- Metrics: [analyzable-coverage %, false-positive count where relevant]

Code review:
- Findings: [count by severity]
- Fixes applied: [brief summary]

Blockers/surprises: [PRD questions, dependency issues, or "none"]
```

### Parallelization
- Independent tasks within a wave can run in parallel
- To parallelize: send ONE message with MULTIPLE Agent tool calls (e.g., spawn P0-04 and P0-06 subagents in the same message for Wave 1)
- Do NOT spawn and then poll — let them run concurrently
- Integration gates (P0-12, P0-13) are sequential and run only after their dependencies

### State Management (YOU Own This)
You are responsible for:
- Setting CURRENT TASK in P0-implementation-workflow.md before each task
- Updating TASKS.md checkboxes ([x]) after REPORT passes
- Tracking decisions and issues across tasks (keep a running log in your context)
- Reporting progress to me after each WAVE completes (not after every task)

---

## NON-NEGOTIABLES (a violation is a bug, not a style choice)

- **Functional core is pure** with zero IO; all IO behind ports/adapters (guidelines §4)
- **Every external boundary validated** with a Zod schema. Strict TypeScript, no `any`
- **Untrusted PR code executes ONLY in the sandbox.** Sandbox security tests (egress/timeout/escape) are **release-blocking**
- **PRECISION IS CORRECTNESS:** a false positive on the `behavior_preserving` or `nondeterministic` fixture **fails the build**. Drive false positives to zero.
- **Determinism:** same seed ⇒ same diff set. `dependency-cruiser` (no IO in core, no cycles) must pass in CI

---

## FIXTURE REGIMES (The Oracle)

Every implementation must pass these five fixture PRs (built in P0-01, verified throughout):

- **`behavior_preserving`** → refactor with zero behavior change → MUST produce zero diffs (false-positive guard)
- **`planted_regression`** → edge-case change → MUST catch, cluster, minimize to minimal input
- **`nondeterministic`** → reads `Date.now()` / `Math.random()` → MUST filter, never report
- **`effectful`** → hits DB/network/fs → MUST classify `skip`, never execute
- **`intended_change`** → labeled Intended by reviewer → MUST suppress on re-run

If `behavior_preserving` produces a diff, the build fails. Precision = correctness.

---

## VERIFY FOR REAL

Tests passing ≠ feature working. Each task's VERIFY step must:
- Run against the named fixture PRs (where the task allows end-to-end testing)
- Inspect the actual output (not just "tests passed")
- Measure coverage and false positives where relevant (P0-03, P0-07, P0-11)
- Manually check edge cases

Do NOT proceed to REVIEW until VERIFY passes.

---

## FAILURE HANDLING

If a subagent's VERIFY fails:
1. Analyze the failure and have the subagent fix it
2. Re-run VERIFY
3. If it fails again, **STOP and ask me** (do not loop indefinitely)

If REVIEW finds a major architectural or security issue, **STOP and ask me** before proceeding.

---

## STOP AND ASK IF

- A PRD/guideline reference is unclear or underspecified
- Verification fails repeatedly despite fixes (especially false positives you can't eliminate)
- Code review surfaces a major architectural or security issue
- A dependency blocks the current task
- The pure/effectful boundary (PRD §14 Open Q#1) is narrower than expected and kills coverage

---

## REPORTING

**After each WAVE completes** (not after every task), report:
- Wave number + tasks completed
- Key metrics: analyzable-coverage % (where measured), false-positive count
- Any surprises, PRD/guideline issues, or decisions made
- What's next

**Final report** (when P0-13 passes):
- Summary of all 13 tasks
- Path to TRYING-IT.md so I can test it myself
- Any open questions or known issues

---

## TOKEN BUDGET / COST AWARENESS

This is a large-scale orchestration (500k–1M+ tokens). Be efficient:
- Subagents get minimal context (not full docs, not conversation history)
- Discard subagent transcripts; keep only structured reports
- If your context grows unwieldy, summarize completed waves and prune details

---

## BEGIN

Set CURRENT TASK = P0-01 in P0-implementation-workflow.md, spawn a subagent with:
- The P0-01 task entry from TASKS.md
- The P0-01 Task Registry block from P0-implementation-workflow.md
- PRD §8 (GitHub App, queue, reporter skeleton)
- Guidelines §1–4, §16–17 (scaffold, stack, structure, CI/CD)

Proceed through the dependency waves until P0-13 passes, then give me the TRYING-IT.md runbook.
