# Trying Plumb — End-to-End Guide

This guide walks you through installing and testing Plumb on a fresh GitHub repo. By the end, you will have seen Plumb catch a behavioral regression, label a change as Intended, and confirm suppression on re-run.

## Prerequisites

- Node.js 22+ (check with `node --version`)
- pnpm 10+ (`corepack enable && corepack prepare pnpm@10.13.1 --activate`)
- Docker and Docker Compose
- A GitHub account with permission to create repos and GitHub Apps
- The `gh` CLI authenticated (`gh auth status`)

## 1. Clone the repo

```bash
git clone <this-repo-url> plumb
cd plumb
pnpm install
```

## 2. Create a GitHub App

1. Go to https://github.com/settings/apps/new
2. Fill in:
   - **Name:** `Plumb-<your-username>` (must be globally unique)
   - **Homepage URL:** `http://localhost:3000`
   - **Webhook URL:** Your public URL (use ngrok/smee for local dev):
     ```bash
     npx smee-client --url https://smee.io/new --target http://localhost:3000/webhooks/github
     ```
   - **Webhook secret:** Generate one: `openssl rand -hex 20`
3. Set permissions:
   - **Repository permissions:**
     - Contents: Read
     - Pull requests: Read & Write
     - Checks: Read & Write (for block mode)
   - **Subscribe to events:**
     - Pull request
4. Click "Create GitHub App"
5. Note the **App ID** from the app settings page
6. Generate a **private key** (downloads a .pem file)

## 3. Configure environment

```bash
cp .env.example .env
```

Edit `.env` with your values:

```
PORT=3000
REDIS_URL=redis://localhost:6379
DATABASE_URL=postgres://plumb:plumb@localhost:5432/plumb
GITHUB_APP_ID=<your-app-id>
GITHUB_PRIVATE_KEY="<paste contents of .pem file, with \n for newlines>"
GITHUB_WEBHOOK_SECRET=<your-webhook-secret>
ANTHROPIC_API_KEY=sk-ant-<your-key>
NODE_ENV=development
LOG_LEVEL=info
```

For the private key, convert newlines:
```bash
awk 'NF {sub(/\r/, ""); printf "%s\\n",$0;}' your-app.pem
```

## 4. Start services

```bash
docker compose up
```

This starts:
- PostgreSQL on port 5432
- Redis on port 6379
- Plumb server on port 3000
- Plumb worker (background processor)

Wait until you see "Server started" and "Worker started" in the logs.

## 5. Install the App on a test repo

1. Go to `https://github.com/settings/apps/<your-app-name>/installations`
2. Click "Install" and select a test repository (or create one in step 6)

## 6. Seed the fixture demo repo

```bash
./scripts/seed-fixtures.sh <your-github-username>
```

This creates `<your-username>/plumb-demo` with 5 fixture PRs:
1. **planted-regression** — removes empty-cart check (should be caught)
2. **behavior-preserving** — renames variable (should be quiet)
3. **nondeterministic** — adds Date.now() function (should be filtered)
4. **effectful** — adds database function (should be skipped)
5. **intended-change** — caps discount at 50% (should be caught, then suppressible)

## 7. Verify the planted regression is caught

Open the `fixture/planted-regression` PR in your browser. Within 30-60 seconds, Plumb should post a comment showing:

- **computeTotal** behavioral change detected
- Diff kind: `stopped_throwing`
- Minimal input: empty array `[]`
- Base: throws `EmptyCartError`
- Head: returns `0`

If you don't see a comment, check the docker logs:
```bash
docker compose logs worker --tail=50
```

## 8. Verify behavior-preserving is quiet

Open the `fixture/behavior-preserving` PR. Plumb should post a comment saying "no behavioral changes detected" (or no comment at all if configured to be silent on clean PRs).

## 9. Label a change as Intended

On the planted-regression PR comment, find the change and add a label:
- React with a specific emoji or use Plumb's label API
- For the MVP: the store tracks labels per change identity

To label via the API (if available):
```bash
curl -X POST http://localhost:3000/api/labels \
  -H "Content-Type: application/json" \
  -d '{"repoId": 1, "changeIdentity": "<from-comment>", "label": "intended"}'
```

## 10. Verify suppression on re-run

Trigger a re-run by pushing an empty commit to the planted-regression branch:
```bash
cd /tmp/plumb-demo
git checkout fixture/planted-regression
git commit --allow-empty -m "trigger re-run"
git push
```

Plumb should re-analyze and suppress the previously-labeled change. The comment should either disappear or show "no new behavioral changes."

## 11. Verify effectful functions are skipped

Open the `fixture/effectful` PR. Plumb should report that the database functions were skipped (classified as effectful) and not executed in the sandbox.

## Running the acceptance smoke test (offline)

To verify the pipeline logic without GitHub:

```bash
pnpm acceptance
```

This runs the planted-regression fixture through the full pipeline with fake adapters and exits 0 if all assertions pass.

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| No comment appears | Check webhook delivery in GitHub App settings > Advanced. Verify smee/ngrok is forwarding. |
| "Invalid signature" in logs | Ensure `GITHUB_WEBHOOK_SECRET` matches what you set in the App. |
| Worker crashes | Check `docker compose logs worker`. Likely a missing env var or connection issue. |
| Sandbox timeout | The sandbox has CPU/time limits. Check if Docker has enough resources allocated. |
| "No analyzable targets" | The function must be exported and pure. Check the classification in worker logs. |
