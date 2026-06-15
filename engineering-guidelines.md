# Engineering Guidelines & Architecture — Plumb (MVP)

Companion to `plumb-mvp-prd.md` and `P0-implementation-workflow.md`. **Every IMPLEMENT step must conform to this document.** The output of P0 is an MVP-ready platform with sound software engineering — not a working demo bolted together.

---

## 0. What "sound software engineering" means here

We sell behavioral guarantees on *other people's* code. Our own code must embody what we preach:

- **Pure, deterministic core.** The analysis pipeline is a set of pure functions: same inputs → same outputs, no IO. All side effects (GitHub, DB, sandbox, LLM) live at the edges.
- **Typed at every boundary.** No untyped external data enters the system; everything is validated with a schema at the edge.
- **Property-tested where it matters.** The core stages have property tests, not just examples — because that's the whole pitch (∀, not ∃).
- **Secure by construction.** Untrusted PR code only ever runs inside the sandbox, never in our processes.
- **Reproducible.** Pinned toolchain, seeded runs, no hidden nondeterminism.

If a change violates one of these, it is a bug, not a style preference.

---

## 1. Architecture overview

**Pattern:** modular monolith + a separate worker process, organized as a **functional core / imperative shell** with **ports & adapters**.

- **Functional core** (`packages/core`): the pipeline stages as pure functions over plain data. Zero IO. Independently testable and deterministic. This is where most of the product logic lives.
- **Imperative shell** (`apps/*` + adapter packages): wires IO to the core — GitHub, Postgres, the queue, the sandbox, the LLM — each behind a typed port interface defined by the core.
- **Two runtimes:** a `server` (webhook intake + comment callbacks + internal API) and a `worker` (consumes jobs, runs the pipeline). They share packages; they do not call each other directly — they communicate through the queue and the DB.

**Per-PR data flow (the pipeline):**

```
webhook(PR opened/sync)
  → server: validate signature, enqueue job(repo, pr, head_sha)
  → worker: load PR diff (github adapter)
      → change-detection        [core, pure]   → targets
      → purity classifier       [core, pure]   → analyzable | skip
      → input generation        [core + llm]   → input batch (seeded)
      → sandboxed dual-exec      [sandbox]      → base/head results per input
      → flake filter             [core, pure]   → deterministic results only
      → behavioral diff          [core, pure]   → diffs
      → cluster + minimize       [core, pure]   → minimal clusters
      → confidence + suppression [core + store] → surfaced clusters
      → summarize                [llm]          → plain-English per cluster
      → report assembly          [core, pure]   → comment model
      → upsert PR comment        [github]
      → persist run + changes    [store]
  → server: receive Intended/Regression callbacks → persist labels
```

Only the bracketed `[sandbox]`, `[github]`, `[llm]`, `[store]` steps touch the outside world. Everything `[core, pure]` is a pure function and is unit- and property-tested without mocks.

---

## 2. Tech stack

| Concern | Choice | Why |
|---|---|---|
| Language | **TypeScript** (strict) everywhere | We analyze TS/JS; one language for team + agents; deep TS tooling needed anyway |
| Runtime | **Node.js LTS**, pinned in `.nvmrc` | Don't hardcode a version in prose — pin it in the repo |
| Monorepo | **pnpm workspaces** | Fast, disk-efficient, clean package boundaries |
| HTTP server | **Fastify** | Typed, fast, good plugin model (Hono acceptable) |
| GitHub | **Octokit** (`@octokit/*`), App auth via `@octokit/auth-app` | Probot optional to accelerate P0-01 scaffolding |
| Queue/jobs | **BullMQ** + Redis | Durable, retries, dedupe, resumable jobs |
| Database | **Postgres** + **Drizzle ORM** | Relational store; SQL-first, fully typed, no hidden magic (Prisma acceptable) |
| Schemas/validation | **Zod** | One validation layer for webhooks, config, artifacts, LLM IO |
| Sandbox | **Ephemeral hardened container** (baseline) → **gVisor/Firecracker** (hardening) | Untrusted-code isolation; see §8 |
| Input generation | **fast-check** (+ LLM edge cases) | Type-directed arbitraries *and* the shrinker for minimization |
| LLM | **Anthropic API**, small/fast model for summarize | Behind an interface; swappable; cost-controlled (§9) |
| Tests | **Vitest** + **fast-check** | TS-native, fast; property tests first-class |
| Lint/format | **Biome** | Lint + format in one fast tool (ESLint+Prettier acceptable) |
| Arch enforcement | **dependency-cruiser** | Enforce "no IO in core" and "no cycles" in CI |
| Logging | **pino** (structured) | Fast, JSON, redaction-friendly |
| Tracing/metrics | **OpenTelemetry** | Stage spans + the PRD §11 metrics |
| Local bring-up | **docker-compose** | One command for server+worker+Postgres+Redis+sandbox (ties to P0-13) |

Pin all versions via the lockfile and pinned base images. Do not assert "latest" versions in code or docs.

---

## 3. Repository structure

```
plumb/
├─ apps/
│  ├─ server/                  # Fastify: webhook intake, comment callbacks, internal API
│  └─ worker/                  # BullMQ worker: runs the per-PR pipeline (wires core + adapters)
├─ packages/
│  ├─ core/                    # PURE functional core — NO IO. Defines port interfaces.
│  │  ├─ change-detection/     # P0-02
│  │  ├─ purity/               # P0-03  ⚠️ load-bearing
│  │  ├─ input-gen/            # P0-04 (type→arbitrary; LLM call is injected via a port)
│  │  ├─ flake/                # P0-06
│  │  ├─ diff/                 # P0-07
│  │  ├─ cluster-minimize/     # P0-07
│  │  ├─ confidence/           # P0-11
│  │  ├─ report/               # P0-08/09 comment MODEL assembly (no LLM, no markdown IO)
│  │  └─ ports.ts              # interfaces the shell must implement (LLM, Sandbox, Store, Github)
│  ├─ sandbox/                 # P0-05/06 dual-execution runner (isolation, base/head, capture)
│  ├─ github/                  # P0-01/09 Octokit adapter: diff fetch, comment upsert, checks/gating
│  ├─ llm/                     # P0-04/08 Anthropic adapter behind core's LLM port
│  ├─ store/                   # P0-10 Drizzle schema, migrations, repositories
│  ├─ schemas/                 # Zod schemas: webhook, config, artifacts, change-identity, LLM IO
│  ├─ config/                  # validated env/config loader
│  └─ observability/           # logger, metrics, tracing helpers
├─ fixtures/                   # demo repo + 5 fixture PR scenarios (P0-01, used everywhere)
├─ scripts/                    # acceptance smoke script, demo-repo seeder, dev tooling (P0-13)
├─ docs/                       # plumb-mvp-prd.md, P0-implementation-workflow.md, TASKS.md, this file
├─ docker-compose.yml          # P0-13 one-command bring-up
├─ TRYING-IT.md                # P0-13 end-user runbook
├─ tsconfig.base.json
├─ biome.json
├─ .nvmrc
└─ package.json                # pnpm workspace root
```

**Task → module map** is intentional: each P0 task maps to one package/dir, so subagents get a tight, isolated scope (per the workflow's Orchestration section).

---

## 4. Module boundaries & dependency rules

- `core` depends on **nothing but `schemas`** (types). It defines the port interfaces in `core/ports.ts`; it never imports an adapter.
- Adapters (`github`, `llm`, `store`, `sandbox`) depend on `core` (to implement its ports) and `schemas`. They never depend on each other.
- `apps/*` depend on everything and do the wiring (dependency injection at startup).
- **No cycles. No IO in `core`.** Both are enforced in CI by dependency-cruiser — a violation fails the build.

Dependency injection: the worker constructs the adapters and passes them into the core pipeline as port implementations. The core's tests pass fakes. This is what makes the pipeline deterministic and testable without the network.

---

## 5. Code guidelines (TypeScript)

- **Strict tsconfig:** `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`, `verbatimModuleSyntax`. No implicit `any`.
- **Ban `any`.** Use `unknown` + narrowing or a Zod parse. External data is `unknown` until validated.
- **Validate at the boundary.** Every webhook payload, config value, LLM response, and persisted artifact is parsed with a Zod schema from `packages/schemas` before use.
- **Errors:** the core returns typed results (`Result<T, E>` or a discriminated union) rather than throwing for expected failures; throwing is reserved for true invariants/bugs. Adapters may throw IO errors, caught and mapped at the worker boundary.
- **Purity & immutability in core:** no mutation of inputs, no `Date.now()`/`Math.random()`/IO inside `core`. Determinism is a hard requirement, not a nicety.
- **Naming & shape:** named exports only; one responsibility per module; functions small and composable; explicit return types on public functions.
- **No swallowed failures.** A stage that fails returns a status; the pipeline degrades to a partial result with a clear status — it never produces no comment (PRD §7, §12).

---

## 6. Data model & persistence

Tables (Drizzle + Postgres), matching PRD §8 store:

- `repos` — installation, repo id, config (mode, thresholds).
- `runs` — per-PR analysis: repo, pr number, head_sha, seed, status, costs, timings, analyzable/skipped counts.
- `reported_changes` — per surfaced cluster: run id, **`change_identity`**, function ref, minimal input, before/after, confidence.
- `labels` — Intended/Regression decisions keyed by `change_identity` + repo.

**`change_identity` is load-bearing** (called out in P0-10): a stable key derived from `{repo, normalized function identity, normalized behavioral signature}` — NOT the run id and NOT the raw input — so the same behavioral change is recognizable across PRs for suppression (P0-11) and, later, the invariant ledger. Specify and test its stability explicitly.

Migrations are versioned and checked into `store/migrations`. No manual schema edits.

---

## 7. The sandbox / untrusted-execution spec (security-critical)

This is the highest-risk component. Requirements:

- Untrusted target code executes **only** inside the sandbox — never in `server`/`worker`.
- **Baseline isolation (MVP):** ephemeral container per run with: no network, read-only root FS, non-root user, dropped Linux capabilities, seccomp profile, and CPU/memory/pids/wall-clock limits. Killed and discarded after each run.
- **Hardening upgrade:** run the container under **gVisor** or as a **Firecracker** microVM. (Optionally execute the JS target inside a V8 isolate via `isolated-vm` for an additional in-process boundary and easy resource caps.)
- **Determinism harness (P0-06):** inside the sandbox, freeze the clock, seed RNG, and stabilize iteration/hash order before executing the target.
- The runner returns a **structured, schema-validated result** (return value, thrown error type+shape, intercepted effect trace) — never raw process output.
- A failed/oversized/timed-out run is a **reported status**, not a crash.

Security tests are release-blocking: egress blocked, timeout kills, no host-FS escape, no secret reachable.

---

## 8. LLM usage guidelines

- The LLM is used in exactly two places: edge-case input generation (P0-04) and cluster summarization (P0-08). Both go through `packages/llm` behind the core's `LLMPort`.
- **Grounding:** summaries must be derived strictly from the captured base/head artifacts. The prompt supplies only those artifacts; the output is validated against a Zod schema; any claim not supported by the artifact is dropped. No hallucinated behavior.
- **Generated inputs are type-checked** against the target signature before they reach the sandbox; malformed ones are discarded.
- **Cost control:** small/fast model for summarization; cap batch sizes; cache by `change_identity`; record token + dollar cost per run (PRD §11). The LLM is never on the critical path for *detecting* a diff — only for describing it — so a model outage degrades to a structured (non-prose) comment, not a failure.

---

## 9. Determinism & reproducibility

- Every run records its **seed**; re-running with the same seed reproduces the same input batch and the same **diff set** (prose may vary; the detected behaviors must not — PRD §12).
- All nondeterminism sources are frozen in the sandbox harness (§7).
- Toolchain pinned: `.nvmrc`, lockfile, pinned base images. Builds are reproducible.

---

## 10. Testing strategy

- **Unit (Vitest):** every core module and adapter.
- **Property-based (fast-check):** the core stages. Key properties: `behavior_preserving ⇒ zero diffs`; `same seed ⇒ same batch`; shrinker terminates and stays in-regime; clustering neither merges distinct nor splits single behaviors.
- **Integration:** the worker pipeline with fake adapters (no network), driven by recorded sandbox results.
- **Acceptance:** the five **fixture PRs** (the epic's oracle) — each must produce its required outcome.
- **Security:** sandbox egress/timeout/escape tests (release-blocking).
- **Determinism:** run the pipeline twice on a fixture → identical diff set.

Coverage: high bar on `core`; pragmatic on adapters. A false positive on the `behavior_preserving` fixture fails the suite — precision is correctness here, not quality.

---

## 11. Design & UX guidelines (the PR comment is the product)

The MVP's primary surface is the GitHub PR comment. Rules:

- **One comment per PR**, upserted (never appended), ranked likely-regression-first.
- Each change: one plain-English line + a collapsible detail (minimal input, before → after) + Intended/Regression controls.
- Always show **"M analyzable, K skipped"** so absence of findings is trustworthy, and a quiet **"no behavioral changes detected"** when clean.
- **Voice:** factual, grounded, non-alarmist. State what changed, not whether it's "dangerous." No hype, no emoji-as-drama.
- **Never block silently.** Block-mode gating is explicit and configurable; the comment always explains the gate.
- **Injection-safe:** escape function names, input values, and error strings rendered into markdown.

Any web/config surface beyond a minimal settings page is out of MVP scope.

---

## 12. Security guidelines (beyond the sandbox)

- **Least-privilege GitHub App:** request only `contents:read`, `pull_requests:write`, `checks:write`. Verify every webhook signature. Use short-lived installation tokens.
- **Secrets:** never in code, logs, or subagent context; loaded from env/secret manager; redacted in pino. No secrets committed (CI secret-scan).
- **No PII retained:** stored inputs are redacted/hashed where they could carry sensitive data.
- **AuthN/Z on callbacks:** the Intended/Regression callback endpoint authenticates the actor and authorizes the repo.

---

## 13. Observability & cost

- **Structured logs** (pino), correlation id per run, no secrets.
- **Traces** (OTel) spanning each pipeline stage.
- **Metrics (instrument from day one):** per-PR latency, LLM tokens + dollar cost, sandbox seconds, **analyzable-coverage %**, and the **true-catch** and **false-positive** counters from PRD §11. These are the numbers that decide the company — they are not optional.

---

## 14. Configuration & secrets

- Config is parsed once at startup via `packages/config` (Zod over `process.env`); invalid config fails fast.
- Per-repo settings (mode: comment vs block; confidence thresholds) live in `repos.config`, optionally overridable by a `plumb.config.json` in the target repo.
- `.env.example` is committed; real `.env` is not.

---

## 15. Error handling & resilience

- Jobs are **idempotent** (keyed by repo + head_sha) and **resumable** (BullMQ checkpoints; re-running a job is safe).
- Retries with backoff; a poison job goes to a dead-letter queue with a clear comment status — never an infinite loop, never a silent drop.
- Per-stage timeouts; a stage failure yields a partial comment + status (PRD §12), never a crash-with-no-comment.

---

## 16. CI/CD & dev workflow

- **PR checks (all blocking):** typecheck, Biome lint/format, unit + property tests, the fixture acceptance subset, dependency-cruiser (no-IO-in-core, no cycles), secret-scan.
- Per the workflow, `/code-review --fix` runs on each task's changes before REPORT.
- `main` is always deployable. Trunk-based with short-lived branches; one task ≈ one branch ≈ one subagent.
- **One-command local:** `docker compose up` brings up server + worker + Postgres + Redis + sandbox runner. `pnpm test` runs the suite from a clean checkout.

---

## 17. Deployment & bring-up (ties to P0-13)

- Everything containerized; images built in CI.
- Local/dev: `docker compose up`. Production: a single container host (Fly.io / Render / Railway / small k8s) — keep MVP infra boring.
- **P0-13 acceptance:** a first-time user, on a fresh repo, can bring it up, install the App, open a planted-regression PR, get a correct ranked comment, label it, and see suppression on re-run — driven by `TRYING-IT.md` and proven by the acceptance smoke script.

---

## 18. The engineering Definition of Done (per change)

A change is done when: it conforms to this document; types are strict and boundaries validated; core additions are pure and property-tested; the relevant fixtures pass; security tests (if touched) pass; dependency rules hold; logs/metrics are wired; and `/code-review --fix` findings are resolved. Green tests on a non-conforming architecture are **not** done.
