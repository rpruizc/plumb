# --- Base stage: install dependencies ---
FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@10.13.1 --activate
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/server/package.json apps/server/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/config/package.json packages/config/package.json
COPY packages/github/package.json packages/github/package.json
COPY packages/llm/package.json packages/llm/package.json
COPY packages/observability/package.json packages/observability/package.json
COPY packages/sandbox/package.json packages/sandbox/package.json
COPY packages/schemas/package.json packages/schemas/package.json
COPY packages/store/package.json packages/store/package.json
RUN pnpm install --frozen-lockfile

# --- Build stage: compile TypeScript ---
FROM base AS build
COPY tsconfig.base.json ./
COPY apps/ apps/
COPY packages/ packages/
RUN pnpm build

# --- Server target ---
FROM node:22-alpine AS server
RUN corepack enable && corepack prepare pnpm@10.13.1 --activate
WORKDIR /app
COPY --from=build /app/ .
EXPOSE 3000
CMD ["node", "apps/server/dist/index.js"]

# --- Worker target ---
FROM node:22-alpine AS worker
RUN corepack enable && corepack prepare pnpm@10.13.1 --activate
WORKDIR /app
COPY --from=build /app/ .
CMD ["node", "apps/worker/dist/index.js"]
