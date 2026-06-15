import { describe, expect, it } from "vitest";
import { renderComment } from "./renderer.js";
import type { AnalysisReport, ReportedChange } from "./types.js";

function makeReport(overrides: Partial<AnalysisReport> = {}): AnalysisReport {
	return {
		repoFullName: "owner/repo",
		prNumber: 42,
		headSha: "abc1234def5678",
		changes: [],
		analyzableCount: 10,
		skippedCount: 3,
		totalFunctions: 13,
		seed: 12345,
		llmCost: { calls: 2, inputTokens: 500, outputTokens: 100 },
		...overrides,
	};
}

function makeChange(overrides: Partial<ReportedChange> = {}): ReportedChange {
	return {
		id: "cluster-1",
		functionName: "calculateTotal",
		summary: "now throws EmptyCartError for empty arrays",
		diffKind: "started_throwing",
		minimalInput: [],
		baseResult: { status: "success", returnValue: 0 },
		headResult: {
			status: "error",
			error: { type: "EmptyCartError", message: "Cart is empty" },
		},
		confidence: 0.85,
		inputCount: 3,
		...overrides,
	};
}

describe("renderComment", () => {
	it("renders a report with changes — correct markdown table + details", () => {
		const report = makeReport({
			changes: [makeChange()],
		});

		const result = renderComment(report);

		// Header
		expect(result).toContain(
			"**Plumb** found **1 behavioral change** in 10 analyzable functions (3 skipped)",
		);

		// Table
		expect(result).toContain("| # | Function | Change | Confidence |");
		expect(result).toContain(
			"| 1 | `calculateTotal` | now throws EmptyCartError for empty arrays | 🔴 High |",
		);

		// Details section
		expect(result).toContain("<details>");
		expect(result).toContain(
			"<summary>1. <code>calculateTotal</code> — now throws EmptyCartError for empty arrays</summary>",
		);
		expect(result).toContain("**Diff kind:** started_throwing");
		expect(result).toContain("**Minimal input:** `[]`");
		expect(result).toContain(
			'**Before:** returned `0`',
		);
		expect(result).toContain(
			"**After:** threw `EmptyCartError`: Cart is empty",
		);
		expect(result).toContain("**Triggered by:** 3 inputs");
		expect(result).toContain("<!-- plumb-change-id:cluster-1 -->");
		expect(result).toContain("</details>");
	});

	it("renders quiet message when no changes", () => {
		const report = makeReport({
			changes: [],
			analyzableCount: 8,
			skippedCount: 2,
		});

		const result = renderComment(report);

		expect(result).toContain(
			"**Plumb** — no behavioral changes detected in 8 analyzable functions (2 skipped)",
		);
		expect(result).not.toContain("| # |");
		expect(result).not.toContain("<details>");
	});

	it("sorts changes by confidence descending — higher confidence first", () => {
		const lowConfidence = makeChange({
			id: "cluster-low",
			functionName: "lowFn",
			confidence: 0.3,
		});
		const highConfidence = makeChange({
			id: "cluster-high",
			functionName: "highFn",
			confidence: 0.9,
		});
		const medConfidence = makeChange({
			id: "cluster-med",
			functionName: "medFn",
			confidence: 0.6,
		});

		const report = makeReport({
			changes: [lowConfidence, highConfidence, medConfidence],
		});

		const result = renderComment(report);

		const highIdx = result.indexOf("`highFn`");
		const medIdx = result.indexOf("`medFn`");
		const lowIdx = result.indexOf("`lowFn`");

		expect(highIdx).toBeLessThan(medIdx);
		expect(medIdx).toBeLessThan(lowIdx);
	});

	it("escapes backticks in function names", () => {
		const change = makeChange({
			functionName: "fn`with`ticks",
		});

		const report = makeReport({ changes: [change] });
		const result = renderComment(report);

		// In table cell (inside code span): backticks escaped
		expect(result).toContain("`fn\\`with\\`ticks`");
		// In HTML <code> context: backticks escaped
		expect(result).toContain("<code>fn\\`with\\`ticks</code>");
	});

	it("escapes HTML entities in error messages", () => {
		const change = makeChange({
			headResult: {
				status: "error",
				error: {
					type: "TypeError",
					message: '<script>alert("xss")</script>',
				},
			},
		});

		const report = makeReport({ changes: [change] });
		const result = renderComment(report);

		expect(result).not.toContain("<script>");
		expect(result).toContain("&lt;script&gt;");
	});

	it("escapes pipe characters in table cell values", () => {
		const change = makeChange({
			summary: "returns a|b instead of c|d",
		});

		const report = makeReport({ changes: [change] });
		const result = renderComment(report);

		// Pipes in the summary column should be escaped
		expect(result).toContain("returns a\\|b instead of c\\|d");
	});

	it("truncates long values with ellipsis", () => {
		const longValue = "x".repeat(300);
		const change = makeChange({
			minimalInput: longValue,
		});

		const report = makeReport({ changes: [change] });
		const result = renderComment(report);

		// The formatted input should be truncated
		expect(result).toContain("...");
		// Should not contain the full 300-char value (quoted it would be 302)
		expect(result).not.toContain(`"${"x".repeat(300)}"`);
	});

	it("renders confidence badges correctly — high, medium, low", () => {
		const high = makeChange({ id: "c1", functionName: "highFn", confidence: 0.8 });
		const medium = makeChange({ id: "c2", functionName: "medFn", confidence: 0.5 });
		const low = makeChange({ id: "c3", functionName: "lowFn", confidence: 0.4 });

		const report = makeReport({ changes: [high, medium, low] });
		const result = renderComment(report);

		expect(result).toContain("🔴 High");
		expect(result).toContain("🟡 Medium");
		expect(result).toContain("🟢 Low");
	});

	it("footer includes seed and short SHA", () => {
		const report = makeReport({
			seed: 99999,
			headSha: "deadbeef12345678",
		});

		const result = renderComment(report);

		expect(result).toContain("seed: 99999");
		expect(result).toContain("deadbee");
		// Short SHA is 7 chars
		expect(result).not.toContain("deadbeef12345678");
	});

	it("always shows M analyzable, K skipped counts in header", () => {
		const report = makeReport({
			changes: [makeChange()],
			analyzableCount: 15,
			skippedCount: 5,
		});

		const result = renderComment(report);

		expect(result).toContain("15 analyzable functions (5 skipped)");
	});

	it("handles plural correctly for multiple changes", () => {
		const report = makeReport({
			changes: [
				makeChange({ id: "c1", functionName: "fn1" }),
				makeChange({ id: "c2", functionName: "fn2" }),
			],
		});

		const result = renderComment(report);

		expect(result).toContain("**2 behavioral changes**");
	});

	it("handles singular correctly for one change", () => {
		const report = makeReport({
			changes: [makeChange()],
		});

		const result = renderComment(report);

		expect(result).toContain("**1 behavioral change**");
	});

	it("escapes HTML in summary text within details section", () => {
		const change = makeChange({
			summary: "returns <b>bold</b> value",
		});

		const report = makeReport({ changes: [change] });
		const result = renderComment(report);

		// In the <summary> tag: HTML should be escaped
		expect(result).toContain("&lt;b&gt;bold&lt;/b&gt;");
	});

	it("handles timeout results", () => {
		const change = makeChange({
			diffKind: "timeout_changed",
			baseResult: { status: "success", returnValue: 42 },
			headResult: { status: "timeout" },
		});

		const report = makeReport({ changes: [change] });
		const result = renderComment(report);

		expect(result).toContain("**After:** timed out");
	});

	it("handles undefined return values", () => {
		const change = makeChange({
			baseResult: { status: "success", returnValue: undefined },
			headResult: { status: "success", returnValue: 42 },
		});

		const report = makeReport({ changes: [change] });
		const result = renderComment(report);

		expect(result).toContain("returned `undefined`");
	});
});
