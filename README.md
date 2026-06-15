# Plumb

Semantic regression guard for agent-generated code. Catches silent behavioral changes in PRs by running dual execution and surfacing plain-English diffs.

## Quick Start

```bash
node --version  # must be >=22
pnpm install
pnpm test
pnpm lint
pnpm dep-check
```

## Architecture

See `engineering-guidelines.md` for full details. Key principle: **functional core / imperative shell**.

- `packages/core/` — Pure pipeline logic (no IO)
- `packages/schemas/` — Zod validation for all boundaries
- `packages/github/` — Octokit adapter
- `packages/llm/` — Anthropic adapter
- `packages/store/` — Drizzle/Postgres
- `packages/sandbox/` — Isolated execution
- `apps/server/` — Webhook intake (Fastify)
- `apps/worker/` — Job consumer (BullMQ)
