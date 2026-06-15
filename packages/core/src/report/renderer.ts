/**
 * PR Comment Renderer — pure module that takes an AnalysisReport
 * and renders it as a GitHub PR comment markdown string.
 *
 * This is the product's primary user-facing surface.
 *
 * Rules:
 * - Pure function: no IO, no side effects
 * - Injection-safe: all user-supplied content is escaped
 * - Single-comment discipline: one comment per PR (upsert handled by adapter)
 * - Changes sorted by confidence descending (likely regression first)
 *
 * This module is PURE: no IO, no randomness, no time access.
 */

import type { AnalysisReport, ReportedChange } from "./types.js";

/**
 * Render an AnalysisReport as a GitHub PR comment markdown string.
 */
export function renderComment(report: AnalysisReport): string {
	const shortSha = report.headSha.slice(0, 7);
	const footer = `---\n<sub>Plumb · seed: ${report.seed} · ${shortSha}</sub>`;

	if (report.changes.length === 0) {
		return [
			`**Plumb** — no behavioral changes detected in ${report.analyzableCount} analyzable functions (${report.skippedCount} skipped)`,
			"",
			footer,
		].join("\n");
	}

	// Sort by confidence descending
	const sorted = [...report.changes].sort((a, b) => b.confidence - a.confidence);

	const lines: string[] = [];

	// Header
	const n = sorted.length;
	lines.push(
		`**Plumb** found **${n} behavioral change${n === 1 ? "" : "s"}** in ${report.analyzableCount} analyzable functions (${report.skippedCount} skipped)`,
	);
	lines.push("");

	// Table
	lines.push("| # | Function | Change | Confidence |");
	lines.push("|---|----------|--------|------------|");

	for (let i = 0; i < sorted.length; i++) {
		const change = sorted[i]!;
		const num = i + 1;
		const fnName = escapeTableCell(escapeBackticks(change.functionName));
		const summary = escapeTableCell(change.summary);
		const badge = confidenceBadge(change.confidence);
		lines.push(`| ${num} | \`${fnName}\` | ${summary} | ${badge} |`);
	}

	lines.push("");

	// Detail sections
	for (let i = 0; i < sorted.length; i++) {
		const change = sorted[i]!;
		const num = i + 1;
		const fnNameEscaped = escapeHtml(escapeBackticks(change.functionName));
		const summaryEscaped = escapeHtml(change.summary);

		lines.push("<details>");
		lines.push(
			`<summary>${num}. <code>${fnNameEscaped}</code> — ${summaryEscaped}</summary>`,
		);
		lines.push("");
		lines.push(`**Diff kind:** ${change.diffKind}`);
		lines.push(`**Minimal input:** \`${truncate(formatValue(change.minimalInput))}\``);
		lines.push(`**Before:** ${formatResult(change.baseResult)}`);
		lines.push(`**After:** ${formatResult(change.headResult)}`);
		lines.push(`**Triggered by:** ${change.inputCount} inputs`);
		lines.push("");
		lines.push(`<!-- plumb-change-id:${change.id} -->`);
		lines.push("</details>");
		lines.push("");
	}

	lines.push(footer);

	return lines.join("\n");
}

/**
 * Format a result for display (Before/After lines).
 */
function formatResult(result: {
	status: string;
	returnValue?: unknown;
	error?: { type: string; message: string };
}): string {
	if (result.status === "error" && result.error) {
		const errType = escapeBackticks(result.error.type);
		const errMsg = escapeHtml(result.error.message);
		return `threw \`${truncate(errType)}\`: ${truncate(errMsg)}`;
	}
	if (result.status === "timeout") {
		return "timed out";
	}
	return `returned \`${truncate(formatValue(result.returnValue))}\``;
}

/**
 * Format a value as a compact JSON-like string.
 */
function formatValue(value: unknown): string {
	if (value === undefined) return "undefined";
	try {
		return JSON.stringify(value);
	} catch {
		return String(value);
	}
}

/**
 * Truncate a string to maxLen characters, appending "..." if truncated.
 */
function truncate(str: string, maxLen = 200): string {
	if (str.length <= maxLen) return str;
	return `${str.slice(0, maxLen - 3)}...`;
}

/**
 * Escape backticks in a string to prevent markdown code span injection.
 */
function escapeBackticks(str: string): string {
	return str.replace(/`/g, "\\`");
}

/**
 * Escape pipe characters for markdown table cells.
 */
function escapeTableCell(str: string): string {
	return str.replace(/\|/g, "\\|");
}

/**
 * Escape HTML entities to prevent injection in HTML contexts.
 */
function escapeHtml(str: string): string {
	return str
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

/**
 * Render a confidence badge based on value.
 * >= 0.8 -> High (red)
 * >= 0.5 -> Medium (yellow)
 * < 0.5 -> Low (green)
 */
function confidenceBadge(confidence: number): string {
	if (confidence >= 0.8) return "🔴 High";
	if (confidence >= 0.5) return "🟡 Medium";
	return "🟢 Low";
}
