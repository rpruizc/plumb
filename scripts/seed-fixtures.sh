#!/usr/bin/env bash
set -euo pipefail

# seed-fixtures.sh — Creates a demo repo with 5 fixture PRs for Plumb testing.
# Prerequisites: gh CLI authenticated, git configured.
#
# Usage:
#   ./scripts/seed-fixtures.sh <github-owner>
#
# Example:
#   ./scripts/seed-fixtures.sh my-github-username
#
# This creates a repo called "plumb-demo" under the given owner and opens 5 PRs.

OWNER="${1:?Usage: ./scripts/seed-fixtures.sh <github-owner>}"
REPO_NAME="plumb-demo"
REPO_FULL="${OWNER}/${REPO_NAME}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"
FIXTURES_DIR="${PROJECT_ROOT}/fixtures"
DEMO_DIR="${FIXTURES_DIR}/demo-repo"
WORK_DIR=$(mktemp -d)

cleanup() { rm -rf "$WORK_DIR"; }
trap cleanup EXIT

echo "==> Creating repo ${REPO_FULL} (or using existing)..."
if ! gh repo view "$REPO_FULL" &>/dev/null; then
  gh repo create "$REPO_FULL" --public --confirm
fi

echo "==> Cloning repo..."
gh repo clone "$REPO_FULL" "$WORK_DIR/repo" -- --quiet 2>/dev/null || true
cd "$WORK_DIR/repo"

# Initialize if empty
if [ ! -f "package.json" ]; then
  echo '{ "name": "plumb-demo", "private": true, "type": "module" }' > package.json
fi

# Copy demo-repo source files
mkdir -p src
cp "$DEMO_DIR/src/"*.ts src/

git add -A
git commit -m "Initial demo repo with cart, sort, time-utils, db-user" --allow-empty 2>/dev/null || true
git push -u origin main 2>/dev/null || git push origin main

echo "==> Creating fixture branches and PRs..."

# --- 1. planted-regression ---
echo "  -> planted-regression"
git checkout -b fixture/planted-regression main
# Apply: remove the empty-cart check from computeTotal
sed -i.bak '/if (items.length === 0)/,/throw new Error("EmptyCartError")/d' src/cart.ts
# Also remove the closing brace of that if block
sed -i.bak '/^[[:space:]]*}$/{ N; /^\s*}\s*\n\s*return items.reduce/{ s/}\n/\n/; }; }' src/cart.ts 2>/dev/null || true
# Simpler approach: rewrite the file with the regression
cat > src/cart.ts << 'CARTEOF'
export interface Item {
	name: string;
	price: number;
	quantity: number;
}

export function computeTotal(items: Item[]): number {
	return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}

export function applyDiscount(total: number, discountPercent: number): number {
	if (discountPercent < 0 || discountPercent > 100) {
		throw new Error("InvalidDiscountError");
	}
	return total * (1 - discountPercent / 100);
}

export function formatPrice(amount: number): string {
	return `$${amount.toFixed(2)}`;
}
CARTEOF
rm -f src/cart.ts.bak
git add -A
git commit -m "refactor: simplify computeTotal"
git push -u origin fixture/planted-regression
gh pr create --base main --head fixture/planted-regression \
  --title "Simplify computeTotal" \
  --body "Removed unnecessary empty array check — reduce already handles it."

# --- 2. behavior-preserving ---
echo "  -> behavior-preserving"
git checkout main
git checkout -b fixture/behavior-preserving main
# Rename variable but keep behavior identical
cat > src/cart.ts << 'CARTEOF'
export interface Item {
	name: string;
	price: number;
	quantity: number;
}

export function computeTotal(items: Item[]): number {
	if (items.length === 0) {
		throw new Error("EmptyCartError");
	}
	return items.reduce((acc, item) => acc + item.price * item.quantity, 0);
}

export function applyDiscount(total: number, discountPercent: number): number {
	if (discountPercent < 0 || discountPercent > 100) {
		throw new Error("InvalidDiscountError");
	}
	return total * (1 - discountPercent / 100);
}

export function formatPrice(amount: number): string {
	return `$${amount.toFixed(2)}`;
}
CARTEOF
git add -A
git commit -m "refactor: rename sum to acc in reduce"
git push -u origin fixture/behavior-preserving
gh pr create --base main --head fixture/behavior-preserving \
  --title "Refactor: rename accumulator variable" \
  --body "Pure refactor — renamed sum to acc. No behavioral change."

# --- 3. nondeterministic ---
echo "  -> nondeterministic"
git checkout main
git checkout -b fixture/nondeterministic main
# Modify time-utils to change a nondeterministic function
cat > src/time-utils.ts << 'TIMEEOF'
export function getTimestamp(): number {
	return Math.floor(Date.now() / 1000);
}

export function formatDate(ts: number): string {
	const d = new Date(ts * 1000);
	return d.toISOString().split("T")[0]!;
}

export function isRecent(ts: number, thresholdMs: number = 60000): boolean {
	return Date.now() - ts * 1000 < thresholdMs;
}
TIMEEOF
git add -A
git commit -m "feat: add isRecent helper"
git push -u origin fixture/nondeterministic
gh pr create --base main --head fixture/nondeterministic \
  --title "Add isRecent time utility" \
  --body "Adds a helper that checks if a timestamp is recent. Uses Date.now()."

# --- 4. effectful ---
echo "  -> effectful"
git checkout main
git checkout -b fixture/effectful main
# Modify db-user which has side effects
cat > src/db-user.ts << 'DBEOF'
import { Pool } from "pg";

const pool = new Pool();

export async function getUser(id: number) {
	const result = await pool.query("SELECT * FROM users WHERE id = $1", [id]);
	return result.rows[0] ?? null;
}

export async function createUser(name: string, email: string) {
	const result = await pool.query(
		"INSERT INTO users (name, email) VALUES ($1, $2) RETURNING *",
		[name, email],
	);
	return result.rows[0];
}

export async function deleteUser(id: number) {
	await pool.query("DELETE FROM users WHERE id = $1", [id]);
}
DBEOF
git add -A
git commit -m "feat: add deleteUser function"
git push -u origin fixture/effectful
gh pr create --base main --head fixture/effectful \
  --title "Add deleteUser database function" \
  --body "Adds a function to delete users. Has database side effects."

# --- 5. intended-change ---
echo "  -> intended-change"
git checkout main
git checkout -b fixture/intended-change main
# Change applyDiscount to cap at 50% instead of 100%
cat > src/cart.ts << 'CARTEOF'
export interface Item {
	name: string;
	price: number;
	quantity: number;
}

export function computeTotal(items: Item[]): number {
	if (items.length === 0) {
		throw new Error("EmptyCartError");
	}
	return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}

export function applyDiscount(total: number, discountPercent: number): number {
	if (discountPercent < 0 || discountPercent > 50) {
		throw new Error("InvalidDiscountError");
	}
	return total * (1 - discountPercent / 100);
}

export function formatPrice(amount: number): string {
	return `$${amount.toFixed(2)}`;
}
CARTEOF
git add -A
git commit -m "feat: cap max discount at 50%"
git push -u origin fixture/intended-change
gh pr create --base main --head fixture/intended-change \
  --title "Cap maximum discount at 50%" \
  --body "Business rule: discounts above 50% are no longer allowed. This is an intentional behavioral change."

echo ""
echo "==> Done! 5 fixture PRs created in ${REPO_FULL}:"
echo "    1. fixture/planted-regression  — should be CAUGHT"
echo "    2. fixture/behavior-preserving — should produce NO diffs"
echo "    3. fixture/nondeterministic    — should be FILTERED (Date.now)"
echo "    4. fixture/effectful           — should be SKIPPED (DB calls)"
echo "    5. fixture/intended-change     — should be caught, then SUPPRESSED after labeling"
echo ""
echo "Install the Plumb GitHub App on this repo to start testing."
