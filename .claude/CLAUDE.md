# Plumb — Project Context for AI Agents

**What this is:** Plumb is a GitHub App that catches silent behavioral regressions in agent-generated code by running dual execution (base vs head) and surfacing behavioral diffs as plain-English PR comments.

**Status:** Pre-implementation. Epic P0 (the MVP) is defined and ready for orchestrated agent implementation.

---

## Navigation — Read These First

Before implementing any task, agents MUST read these documents in order:

1. **[plumb-mvp-prd.md](../plumb-mvp-prd.md)** — WHAT and WHY (product vision, functional requirements FR-1 through FR-8, success metrics, scope)
2. **[TASKS.md](../TASKS.md)** — WHAT to build (canonical task list P0-01 through P0-13, acceptance criteria, dependency waves)
3. **[engineering-guidelines.md](../engineering-guidelines.md)** — HOW to build it (architecture, tech stack, module boundaries, security rules, testing strategy)
4. **[P0-implementation-workflow.md](../P0-implementation-workflow.md)** — HOW to execute (the 4-step implement → verify → review → report loop, fixture regimes, orchestration protocol)

These four documents are the complete specification. If something is unclear, ask — do not guess.

---

## Multi-Agent Orchestration Protocol

This project is designed for **orchestrated multi-agent implementation**. The workflow file (`P0-implementation-workflow.md`) contains detailed instructions, but here's the summary:

### When to Spawn Subagents

Spawn a subagent to:
- **Run a single P0 task end-to-end** (the default isolation unit) — pass only that task's definition, its PRD references, and the engineering guidelines
- **Split a heavy task across loop steps** (one subagent for IMPLEMENT, another for VERIFY, another for REVIEW) to keep context clean
- **Run throwaway spikes** (research, proof-of-concept) without polluting the main context

### Context Hygiene (Critical)

- Pass each subagent the **minimum** it needs: the specific task entry from `TASKS.md`, the PRD sections it references, the relevant guidelines sections, and the specific files/modules it will touch
- Require a **compact structured report** back: files changed, test results, fixture verification outcomes, code review findings, open questions
- **Subagents never mark tasks done** — they report; the orchestrator updates `TASKS.md`
- Keep secrets, credentials, and the full conversation history OUT of subagent context

### Parallelism

Independent tasks within a dependency wave (see `TASKS.md` build order) can run in parallel. Integration gates (P0-12, P0-13) are sequential.

---

## Security-Critical Rules (Non-Negotiable)

These rules are **release-blocking**. Any violation is a bug, not a style issue:

1. **No IO in `core`** — The `packages/core/*` modules are pure functions. All side effects (GitHub, DB, sandbox, LLM) live in adapters at the edge. Enforced by dependency-cruiser in CI.

2. **Sandbox isolation** — Untrusted PR code executes ONLY inside the ephemeral sandbox with: no network, read-only FS, non-root user, dropped capabilities, seccomp, CPU/mem/time limits. Security tests are release-blocking.

3. **Validate every boundary** — All external data (webhooks, config, LLM responses, artifacts) is parsed with a Zod schema from `packages/schemas` before use. No `any`, no unvalidated data flow.

4. **No secrets in logs/context** — Secrets loaded from env only; redacted in structured logs; never committed; never passed to subagents.

5. **Deterministic core** — No `Date.now()`, `Math.random()`, or IO inside `core`. Same seed → same results. Property-tested.

---

## Fixture Regimes (The Epic's Oracle)

Every implementation must pass the five fixture PRs (built in P0-01, verified throughout):

- **`behavior_preserving`** — refactor with zero behavioral change → MUST produce zero diffs (false-positive guard)
- **`planted_regression`** — edge-case change → MUST be caught, clustered, minimized
- **`nondeterministic`** — reads `Date.now()` / `Math.random()` → MUST be filtered out, never reported
- **`effectful`** — hits DB/network/fs → MUST be classified `skip`, never executed
- **`intended_change`** — real behavioral change labeled Intended → MUST suppress on re-run

If `behavior_preserving` produces a diff, the build fails. Precision = correctness here.

---

## Quick Start (Local Development)

```bash
# Prereqs: Node.js (see .nvmrc), pnpm, Docker
pnpm install
pnpm build
pnpm test

# After P0-13: one-command bring-up
docker compose up
```

---

## Repository Structure

```
plumb/
├─ apps/
│  ├─ server/          # Webhook intake + callbacks
│  └─ worker/          # BullMQ consumer, runs the pipeline
├─ packages/
│  ├─ core/            # Pure functional pipeline (NO IO)
│  ├─ sandbox/         # Dual-execution runner (security-critical)
│  ├─ github/          # Octokit adapter
│  ├─ llm/             # Anthropic adapter (behind LLMPort)
│  ├─ store/           # Drizzle schema + repos
│  └─ schemas/         # Zod validation for all boundaries
├─ fixtures/           # Demo repo + 5 fixture PRs
├─ scripts/            # Acceptance smoke test, seeder
├─ docs/               # (the 4 key docs listed above)
└─ docker-compose.yml  # P0-13 one-command bring-up
```

See `engineering-guidelines.md` §3 for the full structure and task→module mapping.

---

## The Epic Definition of Done

**P0 is NOT complete when tests pass.** P0 is complete when **a first-time user can install Plumb on a fresh GitHub repo, open a PR, get a correct ranked comment, label a change Intended/Regression, and see suppression on re-run** — driven by `TRYING-IT.md` and proven by the acceptance smoke script.

**P0-13 is the gate that proves this.** Treat the epic as open until P0-13 passes as an end-user test on a fresh repo.

---

## Key Metrics (Instrumented from Day One)

These are the numbers that decide the company — they are not optional:

- **True-catch rate** — % of PRs where Plumb surfaced a regression the reviewer would have missed (the PMF signal)
- **False-positive rate** — bogus diffs per PR (the kill metric — if high, teams mute it)
- **Analyzable-coverage %** — % of changed functions Plumb could analyze (validates the pure-function scoping bet)
- Per-PR: latency, LLM tokens + cost, sandbox seconds

See PRD §11 and guidelines §13 for instrumentation details.

---

## When to Stop and Ask

Stop and ask the user if:
- A PRD requirement is unclear or underspecified
- Verification fails repeatedly despite fixes (especially: false positives you can't eliminate)
- A code review surfaces a major architectural or security issue
- A dependency is blocking the current task
- You discover that the pure/effectful boundary (Open Question #1 in PRD §14) is narrower than expected and would kill coverage

---

## Tech Stack (Pinned)

- **Language:** TypeScript (strict everywhere)
- **Runtime:** Node.js LTS (see `.nvmrc`)
- **Monorepo:** pnpm workspaces
- **Server:** Fastify
- **Queue:** BullMQ + Redis
- **Database:** Postgres + Drizzle ORM
- **Validation:** Zod (every boundary)
- **Sandbox:** Ephemeral hardened containers → gVisor/Firecracker
- **Input generation:** fast-check + LLM edge cases
- **LLM:** Anthropic API (small/fast model, behind LLMPort)
- **Tests:** Vitest + fast-check (property tests first-class)
- **Lint/format:** Biome
- **Arch enforcement:** dependency-cruiser (no IO in core, no cycles)

See `engineering-guidelines.md` §2 for rationale.

---

## Workflow Summary (Per Task)

For each P0 task:

1. **IMPLEMENT** — Read task definition + PRD refs + guidelines; write code + tests in the appropriate module
2. **VERIFY** — Run on the relevant fixture PRs; check edge cases; do NOT proceed until verification passes
3. **REVIEW** — Run `/code-review --fix`; address ALL findings (bugs, then quality); re-verify if needed
4. **REPORT** — Only if all steps pass: update `TASKS.md` to mark `[x]`; report what you implemented, verification results (which fixtures, what passed/failed, analyzable-coverage % where relevant), code review findings, surprises

See `P0-implementation-workflow.md` for detailed instructions and the Task Registry (verification focus per task).

---

## Notes for Agents

- **Do not skip verification.** Tests passing ≠ feature working. You must run the analysis on fixture PRs and inspect the output.
- **Precision is the product.** A false positive on `behavior_preserving` is an existential bug. Drive false positives to zero before reporting done.
- **Security is first-class.** You execute untrusted PR code. Treat sandbox escape, egress, and injection as release-blocking.
- **Fix issues immediately.** Do not accumulate technical debt. If review finds a problem, fix it before reporting done.
- **Document surprises.** If something doesn't work as expected, note it — it may be a PRD issue or hidden dependency.
- **Done = a product the founder can try.** The epic isn't finished until P0-13 passes: install → open PR → see comment → label → suppression. If the founder can't exercise it as an end user in minutes, P0 is still open.
