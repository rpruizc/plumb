# PRD — Plumb (MVP)
### Semantic regression guard for agent-generated code

**Working name:** Plumb _(placeholder — "plumb" = exactly true/vertical)_
**Status:** Draft v0.1
**Date:** June 14, 2026
**Owner:** Founder
**Scope of this doc:** The MVP only. The invariant ledger and proof escalation are described as roadmap, not MVP.

---

## 1. Summary

Plumb is a GitHub app that answers one question a human reviewer hates spending time on: **did this change silently alter behavior it shouldn't have?**

On every pull request, Plumb runs the pre-change and post-change versions of the changed code against the same generated inputs, and surfaces a plain-English **behavioral diff** — e.g. _"When `items` is empty, `computeTotal` now returns `0` instead of throwing `EmptyCartError`."_ The reviewer marks each diff as **intended** or **regression**. No specification, no proofs, no setup required to get value on the first PR.

The MVP deliberately delivers value with zero formal-methods literacy required from the user. That literacy requirement gets added back later, by the user's choice, when behavioral diffs graduate into a persistent invariant ledger (roadmap).

---

## 2. Problem

Coding agents generate code faster than humans can review it. Review capacity — not code output — is the 2026 bottleneck. The specific, repeatable failure mode is **silent behavioral drift**: an agent makes a local change to satisfy a task and, as a side effect, alters behavior elsewhere (a changed edge-case return, a swallowed error, a broken ordering assumption) that no test covers and the reviewer doesn't catch.

Tests only tell you about behavior someone thought to write a test for. The diff itself tells you nothing about behavior. So the reviewer is left manually reasoning about the full behavioral surface of every agent PR. That doesn't scale, and it's where regressions slip through.

---

## 3. Strategic positioning

- **Not competing with the funded provers.** Harmonic, Axiom, and the vericoding research live at the _prove-a-clean-spec_ end. Plumb lives at the _what-changed-and-is-it-intended_ end. We are upstream of them; later we can route to them.
- **Not competing with AWS.** Bedrock's Automated Reasoning checks own enterprise _policy/compliance_ validation of LLM chat outputs. Plumb owns _code behavior_ in the developer's PR loop, for the mid-market.
- **Wedge, not platform (yet).** The painkiller is "catch the regression the agent broke." The platform (invariant ledger → proofs) is earned after the wedge lands.

---

## 4. Target user & jobs-to-be-done

**ICP for the MVP:** Series A–B engineering teams (≈5–30 engineers) shipping meaningful volumes of agent-written **TypeScript/Node backend** code, using Cursor or Claude Code heavily, with a real test culture but drowning in agent-PR review.

**Primary persona:** the reviewer / tech lead who merges other people's (and agents') PRs and is accountable for what ships.

**Jobs-to-be-done:**
- "When I review an agent's PR, show me what behavior actually changed so I don't have to reconstruct it by hand."
- "Tell me which of those changes I probably didn't intend."
- "Don't waste my attention — if you cry wolf twice, I'll mute you forever."

---

## 5. MVP solution overview

Plumb installs as a GitHub app. On each PR it:

1. Identifies changed functions/module boundaries in the diff.
2. Generates inputs for each (type-directed fuzzing + LLM-proposed edge cases).
3. Executes the **base** and **head** versions of each function on identical inputs in an isolated sandbox.
4. Compares outputs and observable effects; clusters and minimizes any differences.
5. Posts a structured PR comment describing each behavioral change in plain English.
6. Lets the reviewer label each as **intended** / **regression**, and stores the labels.

**The whole MVP is steps 1–6 for pure and pure-ish TypeScript functions.** That scoping is the central product bet (see §10).

---

## 6. Functional requirements

**FR-1 — Change detection.** Parse the PR diff; identify changed/added exported functions and methods in `.ts`/`.js`. Resolve their signatures and types. Skip changes Plumb can't analyze (UI, config, generated code) and say so.

**FR-2 — Input generation.** For each target function, generate a batch of inputs by (a) type-directed generation from the TS type (via a fast-check-style arbitrary), and (b) an LLM pass proposing semantically interesting / edge-case inputs (empty, boundary, malformed). Seed deterministically.

**FR-3 — Dual execution.** Build/transpile both base and head revisions. Execute each target on the identical input batch in an ephemeral sandbox. Capture: return value, thrown errors, and (where mockable) recorded side-effect calls (DB/HTTP/fs intercepted at the boundary).

**FR-4 — Behavioral diff.** For each input, compare base vs head results structurally. Flag differences. **Discard non-determinism**: run base twice; any behavior that differs base-vs-base is flaky and excluded.

**FR-5 — Cluster & minimize.** Group differing inputs into behavioral clusters; shrink each cluster to a minimal reproducing input.

**FR-6 — Plain-English report.** An LLM turns each cluster into a one-line human description plus the minimal input and the before/after results. Rendered as a PR comment with a table.

**FR-7 — Reviewer feedback.** Each reported change has Intended / Regression controls (PR comment buttons or checkboxes). Labels are persisted per repo.

**FR-8 — Noise control.** A confidence score per cluster; only surface high-confidence diffs. Suppress diffs the team has previously labeled "intended" for the same function/contract.

---

## 7. UX / user flow

1. Dev (or agent) opens a PR.
2. Within minutes, Plumb posts a single comment: **"3 behavioral changes detected, 1 looks unintended."**
3. The comment lists each change: plain-English summary, minimal input, before → after, and an Intended/Regression control.
4. Reviewer scans, labels, merges. A "regression" label can optionally block merge (configurable).
5. If Plumb finds nothing analyzable or nothing changed, it posts a quiet "no behavioral changes detected in N analyzable functions" so the absence is trustworthy, not ambiguous.

**Design principle:** one comment per PR, ranked, never noisy. The product's whole reputation is precision.

---

## 8. Technical architecture (high level)

- **GitHub App** (webhooks on PR open/sync) → job queue.
- **Analyzer:** TS compiler API for diff scoping, signature/type resolution.
- **Input generator:** type→arbitrary mapping + LLM edge-case pass.
- **Runner:** ephemeral isolated containers/microVMs, no network, no secrets, CPU/mem/time limits; builds base and head, executes targets, records results and intercepted effects.
- **Differ:** structural comparison + flake filter + clustering + shrinker.
- **Summarizer:** lightweight LLM call per cluster.
- **Store:** repos, runs, reported changes, reviewer labels (seed corpus for the future ledger).
- **Reporter:** posts/updates the PR comment; receives label callbacks.

---

## 9. Key risks & mitigations

| Risk | Why it's dangerous | Mitigation (MVP) |
|---|---|---|
| **False positives** | Two bad alerts and the team mutes Plumb forever (the Daikon trap). | Only run on pure/pure-ish functions; confidence gating; flake filter; minimize + cluster; suppress previously-"intended" diffs. |
| **Side effects / impurity** | Most backend code touches DB/network; can't just re-run it. | MVP scopes to pure/deterministic functions; auto-detect & skip effectful ones; basic boundary mocking as a stretch. Honest about coverage. |
| **Non-determinism** | Time/RNG/ordering → bogus diffs. | Seed/freeze clock & RNG in harness; base-vs-base flake detection. |
| **Sandboxing untrusted PR code** | Executing arbitrary code from PRs is a security surface. | Ephemeral isolated runners, no secrets/network, strict resource limits. |
| **Cost per PR** | Dual execution + LLM calls add up. | Scope to changed functions only; cache; small models for summarization; cap batch sizes. |
| **"Model eats it"** | Frontier models may reason about diffs natively in-context. | We produce a _checked, persisted, reproducible_ artifact with a minimal counterexample — categorically more trustworthy than an in-context guess. Position on the checked-artifact + persistence, not raw understanding. |

---

## 10. Non-goals (explicitly out of scope for the MVP)

- Invariant mining / the persistent invariant ledger _(next milestone)_.
- Proof escalation to Verus/Dafny/SMT _(later milestone)_.
- Languages other than TypeScript/JavaScript.
- Full coverage of effectful functions (DB/network/fs) beyond basic mocking.
- IDE / editor integration; non-GitHub hosts (GitLab, Bitbucket).
- Architectural / multi-file semantic diffs (we operate at function/module boundary).

---

## 11. Success metrics

**Primary (falsifiable PMF signal):**
- **True-catch rate** — % of merged PRs where Plumb surfaced a behavioral change the reviewer labeled a true regression they'd otherwise have missed. This is the number that decides whether there's a company.

**Guardrail (must stay low or the product dies):**
- **False-positive rate** — bogus/irrelevant behavioral diffs per PR. Target: well under 1 on average; teams keep it enabled.

**Supporting:**
- **Activation/retention** — % of installed teams still enabled and labeling after 14 days.
- **Coverage** — % of changed functions per PR that Plumb could analyze.
- **Sean Ellis** — % of active users who'd be "very disappointed" if Plumb disappeared.

**Kill criteria:** can't get 5 design-partner teams to run it on real PRs (demand isn't there in this framing), OR false-positive rate stays high enough that partners mute it (re-scope to an even narrower function class or a single vertical like authorization logic).

---

## 12. Milestones (90 days)

**Weeks 1–4 — Diff engine, painkiller, no spec.** Change detection + input generation + dual execution + behavioral diff + PR comment, for pure TS functions. Run on your own repos + 2–3 design-partner repos. _Exit signal: surfaces a real behavior change a reviewer cares about._

**Weeks 5–8 — Precision & feedback loop.** Flake filtering, clustering/minimization, confidence gating, Intended/Regression labeling, suppression of known-intended diffs. _Exit signal: true-catch on a regression a human reviewer missed, with FP rate low enough that partners leave it on._

**Weeks 9–12 — Hardening & the next-bet demo.** Sandbox hardening, cost controls, onboarding flow; build ONE end-to-end demo of mining a confirmed invariant from the labeled diffs (the seed of the ledger) to prove the platform trajectory for fundraising/recruiting. _Exit signal: a credible "this becomes a checked invariant ledger" story backed by working code._

---

## 13. Pricing & GTM hypothesis

- **Distribution:** GitHub Marketplace + direct design-partner outreach into the ICP (teams shipping heavy agent-written TS).
- **Pricing hypothesis:** free for OSS and tiny teams; per-repo or per-seat SaaS for teams. Land-and-expand from one repo.
- **Wedge message:** "Catch what the agent silently broke." Not "do formal methods."

---

## 14. Open questions

1. Where exactly is the pure/effectful line drawn for "analyzable," and how much coverage does that leave on real backend repos? (Validate on partner code in week 1.)
2. Is the right merge-gating default "comment only" or "block on labeled regression"?
3. How much of input generation should be LLM vs. type-directed for the best precision/cost tradeoff?
4. Does the labeled-diff corpus accumulate fast enough to make the invariant ledger compelling within ~3 months?
5. Vertical focus question: if precision is hard horizontally, is authorization logic the right narrow beachhead?