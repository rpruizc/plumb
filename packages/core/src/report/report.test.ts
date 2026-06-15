import { describe, expect, it } from "vitest";
import { computeConfidence, fallbackSummary, generateReport } from "./report.js";
import type { BehavioralCluster } from "../cluster-minimize/types.js";
import type { ExecutionRecordResult } from "../flake/types.js";
import type { DiffKind } from "../diff/types.js";
import type {
	ClusterSummaryInput,
	LLMSummaryResult,
	ReportContext,
	ReportLLMPort,
} from "./types.js";

// --- Helpers ---

function successResult(value: unknown): ExecutionRecordResult {
	return { status: "success", returnValue: value };
}

function errorResult(type: string, message: string): ExecutionRecordResult {
	return { status: "error", error: { type, message } };
}

function timeoutResult(): ExecutionRecordResult {
	return { status: "timeout" };
}

function makeCluster(overrides: Partial<BehavioralCluster> = {}): BehavioralCluster {
	return {
		id: "cluster-1",
		functionName: "calculateTotal",
		diffKind: "value_changed",
		minimalInput: 5,
		baseResult: successResult(10),
		headResult: successResult(11),
		allInputs: [5],
		inputCount: 1,
		...overrides,
	};
}

function makeContext(overrides: Partial<ReportContext> = {}): ReportContext {
	return {
		repoFullName: "acme/app",
		prNumber: 42,
		headSha: "abc123",
		analyzableCount: 10,
		skippedCount: 3,
		totalFunctions: 15,
		seed: 12345,
		...overrides,
	};
}

/**
 * Fake LLM port that returns a predictable summary.
 */
function fakeLLMPort(
	summaryFn?: (input: ClusterSummaryInput) => string,
): ReportLLMPort {
	return {
		async summarizeCluster(cluster: ClusterSummaryInput): Promise<LLMSummaryResult> {
			const summary = summaryFn
				? summaryFn(cluster)
				: `${cluster.functionName} behavior changed when called with specific inputs`;
			return { summary, inputTokens: 100, outputTokens: 30 };
		},
	};
}

/**
 * Fake LLM port that always throws (simulates outage).
 */
function failingLLMPort(): ReportLLMPort {
	return {
		async summarizeCluster(_cluster: ClusterSummaryInput): Promise<LLMSummaryResult> {
			throw new Error("LLM service unavailable");
		},
	};
}

/**
 * Fake LLM port that returns empty/invalid summaries.
 */
function emptyLLMPort(): ReportLLMPort {
	return {
		async summarizeCluster(_cluster: ClusterSummaryInput): Promise<LLMSummaryResult> {
			return { summary: "   ", inputTokens: 50, outputTokens: 5 };
		},
	};
}

// --- Tests ---

describe("generateReport", () => {
	it("single cluster → report with one change and correct fields", async () => {
		const clusters = [makeCluster()];
		const context = makeContext();
		const llm = fakeLLMPort();

		const report = await generateReport(clusters, context, llm);

		expect(report.repoFullName).toBe("acme/app");
		expect(report.prNumber).toBe(42);
		expect(report.headSha).toBe("abc123");
		expect(report.changes).toHaveLength(1);
		expect(report.analyzableCount).toBe(10);
		expect(report.skippedCount).toBe(3);
		expect(report.totalFunctions).toBe(15);
		expect(report.seed).toBe(12345);

		const change = report.changes[0]!;
		expect(change.id).toBe("cluster-1");
		expect(change.functionName).toBe("calculateTotal");
		expect(change.diffKind).toBe("value_changed");
		expect(change.minimalInput).toBe(5);
		expect(change.baseResult).toEqual(successResult(10));
		expect(change.headResult).toEqual(successResult(11));
		expect(change.inputCount).toBe(1);
		expect(change.confidence).toBeGreaterThan(0);
		expect(change.confidence).toBeLessThanOrEqual(1);
		expect(typeof change.summary).toBe("string");
		expect(change.summary.length).toBeGreaterThan(0);
	});

	it("multiple clusters → sorted by confidence (most likely regression first)", async () => {
		const clusters = [
			makeCluster({
				id: "cluster-1",
				functionName: "subtleChange",
				diffKind: "value_changed",
				inputCount: 1,
				allInputs: [1],
			}),
			makeCluster({
				id: "cluster-2",
				functionName: "startedThrowing",
				diffKind: "started_throwing",
				inputCount: 5,
				allInputs: [1, 2, 3, 4, 5],
				baseResult: successResult(1),
				headResult: errorResult("TypeError", "null reference"),
			}),
			makeCluster({
				id: "cluster-3",
				functionName: "mediumChange",
				diffKind: "value_changed",
				inputCount: 3,
				allInputs: [1, 2, 3],
			}),
		];
		const context = makeContext();
		const llm = fakeLLMPort();

		const report = await generateReport(clusters, context, llm);

		expect(report.changes).toHaveLength(3);
		// Confidence should be descending
		for (let i = 0; i < report.changes.length - 1; i++) {
			expect(report.changes[i]!.confidence).toBeGreaterThanOrEqual(
				report.changes[i + 1]!.confidence,
			);
		}
		// started_throwing with 5 inputs should be first
		expect(report.changes[0]!.functionName).toBe("startedThrowing");
	});

	it("LLM failure → fallback structured summary used (no crash)", async () => {
		const clusters = [
			makeCluster({
				diffKind: "started_throwing",
				baseResult: successResult(42),
				headResult: errorResult("TypeError", "cannot read property of null"),
			}),
		];
		const context = makeContext();
		const llm = failingLLMPort();

		const report = await generateReport(clusters, context, llm);

		expect(report.changes).toHaveLength(1);
		const change = report.changes[0]!;
		// Should contain the function name and describe the change
		expect(change.summary).toContain("calculateTotal");
		expect(change.summary).toContain("TypeError");
		// LLM cost should be zero since it failed before recording
		expect(report.llmCost.calls).toBe(0);
	});

	it("LLM returns empty summary → fallback used", async () => {
		const clusters = [makeCluster()];
		const context = makeContext();
		const llm = emptyLLMPort();

		const report = await generateReport(clusters, context, llm);

		const change = report.changes[0]!;
		// Should get a structured fallback, not an empty string
		expect(change.summary.length).toBeGreaterThan(0);
		expect(change.summary).toContain("calculateTotal");
		// LLM was still called (and tokens counted), just output was rejected
		expect(report.llmCost.calls).toBe(1);
	});

	it("empty clusters → report with zero changes, only counts", async () => {
		const context = makeContext({ analyzableCount: 5, skippedCount: 8, totalFunctions: 13 });
		const llm = fakeLLMPort();

		const report = await generateReport([], context, llm);

		expect(report.changes).toHaveLength(0);
		expect(report.analyzableCount).toBe(5);
		expect(report.skippedCount).toBe(8);
		expect(report.totalFunctions).toBe(13);
		expect(report.llmCost.calls).toBe(0);
		expect(report.llmCost.inputTokens).toBe(0);
		expect(report.llmCost.outputTokens).toBe(0);
	});

	it("report includes correct analyzable/skipped counts from context", async () => {
		const context = makeContext({
			analyzableCount: 20,
			skippedCount: 5,
			totalFunctions: 30,
		});
		const llm = fakeLLMPort();

		const report = await generateReport([makeCluster()], context, llm);

		expect(report.analyzableCount).toBe(20);
		expect(report.skippedCount).toBe(5);
		expect(report.totalFunctions).toBe(30);
	});

	it("LLM cost is accumulated across multiple clusters", async () => {
		const clusters = [
			makeCluster({ id: "cluster-1" }),
			makeCluster({ id: "cluster-2", functionName: "other" }),
			makeCluster({ id: "cluster-3", functionName: "third" }),
		];
		const context = makeContext();
		const llm = fakeLLMPort();

		const report = await generateReport(clusters, context, llm);

		expect(report.llmCost.calls).toBe(3);
		expect(report.llmCost.inputTokens).toBe(300); // 100 per call
		expect(report.llmCost.outputTokens).toBe(90); // 30 per call
	});

	it("planted_regression scenario: produces meaningful summary", async () => {
		// Simulates a planted regression: a function that used to handle negative
		// numbers correctly now throws for negative inputs
		const clusters = [
			makeCluster({
				id: "cluster-planted",
				functionName: "calculateDiscount",
				diffKind: "started_throwing",
				minimalInput: -1,
				baseResult: successResult(0),
				headResult: errorResult("RangeError", "discount cannot be negative"),
				allInputs: [-1, -5, -100],
				inputCount: 3,
			}),
		];
		const context = makeContext();
		const llm = fakeLLMPort(
			(input) =>
				`${input.functionName} now throws RangeError for negative inputs instead of returning 0`,
		);

		const report = await generateReport(clusters, context, llm);

		const change = report.changes[0]!;
		expect(change.summary).toContain("calculateDiscount");
		expect(change.summary).toContain("RangeError");
		expect(change.summary).toContain("negative");
		expect(change.diffKind).toBe("started_throwing");
		expect(change.minimalInput).toBe(-1);
		expect(change.baseResult.status).toBe("success");
		expect(change.headResult.status).toBe("error");
	});

	it("many-cluster case: handles without bloat, all get summaries", async () => {
		const clusters = Array.from({ length: 20 }, (_, i) =>
			makeCluster({
				id: `cluster-${i + 1}`,
				functionName: `fn${i}`,
				inputCount: i + 1,
				allInputs: Array.from({ length: i + 1 }, (_, j) => j),
			}),
		);
		const context = makeContext();
		const llm = fakeLLMPort();

		const report = await generateReport(clusters, context, llm);

		expect(report.changes).toHaveLength(20);
		expect(report.llmCost.calls).toBe(20);
		// All should have non-empty summaries
		for (const change of report.changes) {
			expect(change.summary.length).toBeGreaterThan(0);
		}
	});

	it("validates and truncates overly long LLM summaries", async () => {
		const longSummary = "A".repeat(600);
		const llm: ReportLLMPort = {
			async summarizeCluster(): Promise<LLMSummaryResult> {
				return { summary: longSummary, inputTokens: 200, outputTokens: 600 };
			},
		};

		const report = await generateReport([makeCluster()], makeContext(), llm);
		expect(report.changes[0]!.summary.length).toBeLessThanOrEqual(500);
		expect(report.changes[0]!.summary.endsWith("...")).toBe(true);
	});
});

describe("computeConfidence", () => {
	it("many-input cluster scores higher than single-input", () => {
		const manyInputs = makeCluster({ inputCount: 5, allInputs: [1, 2, 3, 4, 5] });
		const singleInput = makeCluster({ inputCount: 1, allInputs: [1] });

		expect(computeConfidence(manyInputs)).toBeGreaterThan(computeConfidence(singleInput));
	});

	it("started_throwing scores higher than value_changed (same input count)", () => {
		const throwing = makeCluster({
			diffKind: "started_throwing",
			inputCount: 3,
			allInputs: [1, 2, 3],
		});
		const valueChanged = makeCluster({
			diffKind: "value_changed",
			inputCount: 3,
			allInputs: [1, 2, 3],
		});

		expect(computeConfidence(throwing)).toBeGreaterThan(computeConfidence(valueChanged));
	});

	it("stopped_throwing scores higher than value_changed", () => {
		const stoppedThrowing = makeCluster({
			diffKind: "stopped_throwing",
			inputCount: 2,
			allInputs: [1, 2],
		});
		const valueChanged = makeCluster({
			diffKind: "value_changed",
			inputCount: 2,
			allInputs: [1, 2],
		});

		expect(computeConfidence(stoppedThrowing)).toBeGreaterThan(
			computeConfidence(valueChanged),
		);
	});

	it("returns a value between 0 and 1", () => {
		const cases: BehavioralCluster[] = [
			makeCluster({ inputCount: 1, diffKind: "value_changed" }),
			makeCluster({ inputCount: 100, diffKind: "started_throwing" }),
			makeCluster({ inputCount: 2, diffKind: "timeout_changed" }),
		];

		for (const cluster of cases) {
			const score = computeConfidence(cluster);
			expect(score).toBeGreaterThanOrEqual(0);
			expect(score).toBeLessThanOrEqual(1);
		}
	});

	it("error_changed scores higher than value_changed", () => {
		const errorChanged = makeCluster({
			diffKind: "error_changed",
			inputCount: 2,
			allInputs: [1, 2],
		});
		const valueChanged = makeCluster({
			diffKind: "value_changed",
			inputCount: 2,
			allInputs: [1, 2],
		});

		expect(computeConfidence(errorChanged)).toBeGreaterThan(
			computeConfidence(valueChanged),
		);
	});
});

describe("fallbackSummary", () => {
	it("started_throwing: names the error type", () => {
		const summary = fallbackSummary({
			functionName: "validate",
			diffKind: "started_throwing",
			minimalInput: "bad",
			baseResult: successResult(true),
			headResult: errorResult("TypeError", "invalid"),
			inputCount: 1,
		});

		expect(summary).toContain("validate");
		expect(summary).toContain("TypeError");
		expect(summary).toContain('"bad"');
	});

	it("stopped_throwing: names the old error type", () => {
		const summary = fallbackSummary({
			functionName: "parse",
			diffKind: "stopped_throwing",
			minimalInput: null,
			baseResult: errorResult("SyntaxError", "unexpected token"),
			headResult: successResult({}),
			inputCount: 1,
		});

		expect(summary).toContain("parse");
		expect(summary).toContain("SyntaxError");
		expect(summary).toContain("no longer throws");
	});

	it("value_changed: shows before and after values", () => {
		const summary = fallbackSummary({
			functionName: "add",
			diffKind: "value_changed",
			minimalInput: [1, 2],
			baseResult: successResult(3),
			headResult: successResult(4),
			inputCount: 1,
		});

		expect(summary).toContain("add");
		expect(summary).toContain("4");
		expect(summary).toContain("3");
	});

	it("timeout_changed (head times out): describes the timeout", () => {
		const summary = fallbackSummary({
			functionName: "compute",
			diffKind: "timeout_changed",
			minimalInput: 99,
			baseResult: successResult(100),
			headResult: timeoutResult(),
			inputCount: 1,
		});

		expect(summary).toContain("compute");
		expect(summary).toContain("times out");
	});

	it("timeout_changed (head no longer times out): describes recovery", () => {
		const summary = fallbackSummary({
			functionName: "compute",
			diffKind: "timeout_changed",
			minimalInput: 99,
			baseResult: timeoutResult(),
			headResult: successResult(100),
			inputCount: 1,
		});

		expect(summary).toContain("compute");
		expect(summary).toContain("no longer times out");
	});

	it("truncates very long input values", () => {
		const longInput = "x".repeat(200);
		const summary = fallbackSummary({
			functionName: "fn",
			diffKind: "value_changed",
			minimalInput: longInput,
			baseResult: successResult(1),
			headResult: successResult(2),
			inputCount: 1,
		});

		// The formatted input should be truncated
		expect(summary.length).toBeLessThan(300);
	});
});
