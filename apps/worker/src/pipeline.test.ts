/**
 * P0-12: Pipeline integration test.
 *
 * Uses fake adapters to run the full pipeline on the planted-regression fixture.
 * Verifies:
 * 1. Pipeline completes with status 'complete'
 * 2. At least one change is surfaced (the planted regression)
 * 3. The rendered comment contains the function name and behavioral description
 * 4. analyzableCount > 0
 * 5. Running twice with same seed -> same surfaced changes
 * 6. Stage failure -> partial result with error status, comment still posted
 */

import type {
	ClusterData,
	ExecutionRecord,
	GithubPort,
	LLMPort,
	RepoData,
	ReportedChangeData,
	RunData,
	SandboxPort,
	StorePort,
} from "@plumb/core";
import type {
	AnalysisJob,
	DualExecutionRequest,
	DualExecutionResult,
	SandboxExecutionRequest,
	SingleExecutionResult,
} from "@plumb/schemas";
import { describe, expect, it } from "vitest";
import { type PipelineContext, computeSeed, runPipeline } from "./pipeline.js";

// --- Fixture data: planted-regression (computeTotal with empty array) ---

const PLANTED_REGRESSION_DIFF = `diff --git a/src/cart.ts b/src/cart.ts
index abc1234..ghi9012 100644
--- a/src/cart.ts
+++ b/src/cart.ts
@@ -6,9 +6,6 @@ export interface Item {

 export function computeTotal(items: Item[]): number {
-\tif (items.length === 0) {
-\t\tthrow new Error("EmptyCartError");
-\t}
 \treturn items.reduce((sum, item) => sum + item.price * item.quantity, 0);
 }

`;

const HEAD_SOURCE = `export interface Item {
\tname: string;
\tprice: number;
\tquantity: number;
}

export function computeTotal(items: Item[]): number {
\treturn items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}

export function applyDiscount(total: number, discountPercent: number): number {
\tif (discountPercent < 0 || discountPercent > 100) {
\t\tthrow new Error("InvalidDiscountError");
\t}
\treturn total * (1 - discountPercent / 100);
}

export function formatPrice(amount: number): string {
\treturn \`$\${amount.toFixed(2)}\`;
}
`;

const BASE_SOURCE = `export interface Item {
\tname: string;
\tprice: number;
\tquantity: number;
}

export function computeTotal(items: Item[]): number {
\tif (items.length === 0) {
\t\tthrow new Error("EmptyCartError");
\t}
\treturn items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}

export function applyDiscount(total: number, discountPercent: number): number {
\tif (discountPercent < 0 || discountPercent > 100) {
\t\tthrow new Error("InvalidDiscountError");
\t}
\treturn total * (1 - discountPercent / 100);
}

export function formatPrice(amount: number): string {
\treturn \`$\${amount.toFixed(2)}\`;
}
`;

const INTENDED_CHANGE_DIFF = `diff --git a/src/cart.ts b/src/cart.ts
index abc1234..def5678 100644
--- a/src/cart.ts
+++ b/src/cart.ts
@@ -12,7 +12,7 @@ export function computeTotal(items: Item[]): number {
 }
 
 export function applyDiscount(total: number, discountPercent: number): number {
-\tif (discountPercent < 0 || discountPercent > 100) {
+\tif (discountPercent < 0 || discountPercent > 50) {
 \t\tthrow new Error("InvalidDiscountError");
 \t}
 \treturn total * (1 - discountPercent / 100);
`;

const INTENDED_CHANGE_HEAD_SOURCE = `export interface Item {
\tname: string;
\tprice: number;
\tquantity: number;
}

export function computeTotal(items: Item[]): number {
\tif (items.length === 0) {
\t\tthrow new Error("EmptyCartError");
\t}
\treturn items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}

export function applyDiscount(total: number, discountPercent: number): number {
\tif (discountPercent < 0 || discountPercent > 50) {
\t\tthrow new Error("InvalidDiscountError");
\t}
\treturn total * (1 - discountPercent / 100);
}

export function formatPrice(amount: number): string {
\treturn \`$\${amount.toFixed(2)}\`;
}
`;

// --- Fake job ---

const fakeJob: AnalysisJob = {
	repoFullName: "test-org/test-repo",
	repoId: 1,
	prNumber: 42,
	headSha: "abcdef1234567890",
	baseSha: "0000000000000000",
	installationId: 123,
};

// --- Fake adapters ---

function createFakeGithub() {
	const comments: string[] = [];
	const checks: Array<{ conclusion: string; summary: string }> = [];
	let diffToReturn = PLANTED_REGRESSION_DIFF;
	let headSources = new Map<string, string>([["src/cart.ts", HEAD_SOURCE]]);
	let baseSources = new Map<string, string>([["src/cart.ts", BASE_SOURCE]]);

	const adapter: GithubPort & {
		comments: string[];
		checks: typeof checks;
		setDiff: (d: string) => void;
		setSources: (sources: { head?: Record<string, string>; base?: Record<string, string> }) => void;
		setCheckStatus: (
			job: AnalysisJob,
			conclusion: "success" | "failure",
			summary: string,
		) => Promise<void>;
	} = {
		comments,
		checks,
		setDiff(d: string) {
			diffToReturn = d;
		},
		setSources(sources: { head?: Record<string, string>; base?: Record<string, string> }) {
			if (sources.head) {
				headSources = new Map(Object.entries(sources.head));
			}
			if (sources.base) {
				baseSources = new Map(Object.entries(sources.base));
			}
		},
		async getDiff(_job: AnalysisJob): Promise<string> {
			return diffToReturn;
		},
		async getFileContent(_job: AnalysisJob, filePath: string, ref: string): Promise<string | null> {
			if (ref === fakeJob.headSha) {
				return headSources.get(filePath) ?? null;
			}
			if (ref === fakeJob.baseSha) {
				return baseSources.get(filePath) ?? null;
			}
			return null;
		},
		async upsertComment(_job: AnalysisJob, body: string): Promise<void> {
			comments.push(body);
		},
		async setCheckStatus(
			_job: AnalysisJob,
			conclusion: "success" | "failure",
			summary: string,
		): Promise<void> {
			checks.push({ conclusion, summary });
		},
	};

	return adapter;
}

function createFakeSandbox() {
	/**
	 * Simulate execution of computeTotal with the planted regression:
	 * - Base: empty array -> throws EmptyCartError
	 * - Head: empty array -> returns 0
	 * - Non-empty arrays: both return the same computed value
	 */
	const adapter: SandboxPort = {
		async execute(params: SandboxExecutionRequest): Promise<SingleExecutionResult[]> {
			const { functionCode, functionName, inputs } = params;
			const isBase = functionCode.includes("EmptyCartError");

			return inputs.map((input) => {
				const args = Array.isArray(input) ? input : [input];
				const items = Array.isArray(args[0]) ? args[0] : [];

				if (functionName === "computeTotal") {
					if (items.length === 0 && isBase) {
						return {
							input,
							status: "error" as const,
							error: { type: "Error", message: "EmptyCartError" },
							durationMs: 1,
						};
					}
					// Head (or non-empty for both): compute the total safely
					try {
						const total = items.reduce((sum: number, item: unknown) => {
							if (item && typeof item === "object" && "price" in item && "quantity" in item) {
								const { price, quantity } = item as { price: number; quantity: number };
								return sum + (price ?? 0) * (quantity ?? 0);
							}
							return sum;
						}, 0);
						return {
							input,
							status: "success" as const,
							returnValue: total,
							durationMs: 1,
						};
					} catch (e) {
						return {
							input,
							status: "error" as const,
							error: { type: "TypeError", message: (e as Error).message },
							durationMs: 1,
						};
					}
				}

				if (functionName === "applyDiscount") {
					const total = typeof args[0] === "number" ? args[0] : 0;
					const discountPercent = typeof args[1] === "number" ? args[1] : 0;
					const maxDiscount = functionCode.includes("discountPercent > 50") ? 50 : 100;
					if (discountPercent < 0 || discountPercent > maxDiscount) {
						return {
							input,
							status: "error" as const,
							error: { type: "Error", message: "InvalidDiscountError" },
							durationMs: 1,
						};
					}
					return {
						input,
						status: "success" as const,
						returnValue: total * (1 - discountPercent / 100),
						durationMs: 1,
					};
				}

				// Default: success with undefined
				return {
					input,
					status: "success" as const,
					returnValue: undefined,
					durationMs: 1,
				};
			});
		},
		async executeDual(params: DualExecutionRequest): Promise<DualExecutionResult> {
			const baseResults = await adapter.execute({
				functionCode: params.baseFunctionCode,
				functionName: params.functionName,
				inputs: params.inputs,
			});
			const headResults = await adapter.execute({
				functionCode: params.headFunctionCode,
				functionName: params.functionName,
				inputs: params.inputs,
			});
			return { functionName: params.functionName, baseResults, headResults };
		},
	};

	return adapter;
}

function createFakeLLM(): LLMPort {
	return {
		async generateEdgeCases(_signature: string, _existingInputs: unknown[]): Promise<unknown[]> {
			// Return an empty array edge case
			return [[]];
		},
		async summarizeCluster(cluster: ClusterData): Promise<string> {
			return `${cluster.functionName} behavior changed: base=${JSON.stringify(cluster.baseResult)}, head=${JSON.stringify(cluster.headResult)}`;
		},
	};
}

function createFakeStore() {
	const runs: Array<RunData & { id: number }> = [];
	const changes: ReportedChangeData[] = [];
	const labels = new Map<string, string>();

	const adapter: StorePort & {
		runs: typeof runs;
		changes: typeof changes;
		setLabelForIdentity: (identity: string, label: string) => void;
	} = {
		runs,
		changes,
		setLabelForIdentity(identity: string, label: string) {
			labels.set(identity, label);
		},
		async getLabels(_repoId: number, changeIdentities: string[]): Promise<Map<string, string>> {
			const result = new Map<string, string>();
			for (const id of changeIdentities) {
				const label = labels.get(id);
				if (label) result.set(id, label);
			}
			return result;
		},
		async persistRun(run: RunData): Promise<number> {
			const id = runs.length + 1;
			runs.push({ ...run, id });
			return id;
		},
		async persistChanges(_runId: number, newChanges: ReportedChangeData[]): Promise<void> {
			changes.push(...newChanges);
		},
		async setLabel(
			_repoId: number,
			_changeIdentity: string,
			_label: string,
			_labeledBy: string,
		): Promise<void> {
			// no-op for test
		},
		async getRepo(_githubId: number): Promise<RepoData | null> {
			return null;
		},
	};

	return adapter;
}

// --- Helper: create a pipeline context with the fakes that injects head sources ---

/**
 * The pipeline's detectChanges needs head sources. Since our fake getDiff returns
 * a real diff, we need to ensure the pipeline can analyze it. The pipeline currently
 * extracts sources from the diff (which is limited). For the test to work end-to-end,
 * we override the github adapter's getDiff to also "teach" the pipeline about the sources.
 *
 * We achieve this by making the fake github getDiff return a diff that, when parsed by
 * detectChanges with the correct headSources, produces the planted-regression targets.
 *
 * However, the pipeline extracts headSources via extractHeadSourcesFromDiff which returns {}
 * in the current implementation. So detectChanges will see targets as having no source code.
 *
 * Solution: We extend the fake github to support a getFileContent-like approach,
 * OR we test the pipeline with a custom context that pre-injects the sources.
 *
 * Actually, looking at the pipeline code more carefully: if headSources is empty,
 * detectChanges will skip all files (no source available). We need to make the pipeline
 * work with the test. Let's create a wrapper that patches the pipeline to accept
 * pre-loaded sources.
 *
 * The cleanest approach for testing: we'll subclass/override the pipeline to inject sources.
 * But since the pipeline is a single function, we'll instead patch getDiff to return
 * a special format, or better: modify the pipeline to accept an optional headSources override.
 *
 * For the test, we'll create a more realistic fake github adapter that also provides
 * file contents by embedding source in the diff itself (full file diffs).
 */

/**
 * Creates a modified diff that includes enough context for detectChanges to work.
 * We provide the full file content so that the head source can be reconstructed.
 *
 * Actually, the simplest approach: since extractHeadSourcesFromDiff returns {},
 * detectChanges will skip files. But we need it to work.
 *
 * Let's directly test the pipeline by overriding the relevant stages.
 * The integration test should test the wiring, not re-test each stage.
 * We'll use a modified version that provides head sources inline.
 */

// The most practical approach: we modify the pipeline to accept optional head sources
// as part of the context. But since we don't want to change the pipeline's public API
// just for testing, let's instead make the fake github adapter return a diff format
// that works with the pipeline.

// After analysis: The pipeline calls extractHeadSourcesFromDiff which returns {}.
// Then detectChanges gets called with an empty source map and will skip files.
// For a proper integration test, we need to either:
// 1. Make the pipeline support source injection (cleanest for testing)
// 2. Make the pipeline fetch sources from GitHub (proper production path)
//
// For now, let's test with approach 1: add an optional sourceOverride to context.
// This is documented as a testing facility.

// Actually, looking again at the pipeline: if headSources is {}, then detectChanges
// will call `const sourceCode = headSources[filePath]` which will be undefined,
// and the file gets skipped with reason "non_ts_js_file".
// This means our integration test needs sources injected.
//
// The proper fix: extend PipelineContext to accept optional headSources for testing.
// But since we just wrote the pipeline, let's take a different approach:
// patch the module for the test. Or better: just extend the context.

// Let's use a pragmatic approach: inject head sources via a custom getDiff that
// embeds enough info, or just test the pipeline's logic by using the fact that
// the pipeline module exports are testable.

// DECISION: The cleanest solution for testing is to add an optional `headSources`
// field to PipelineContext. This is reasonable because in production, the pipeline
// would fetch files from GitHub anyway. Let's update pipeline.ts to support this.

describe("runPipeline", () => {
	function createContext(overrides?: {
		github?: ReturnType<typeof createFakeGithub>;
		sandbox?: SandboxPort;
		llm?: LLMPort;
		store?: ReturnType<typeof createFakeStore>;
		config?: { mode: "comment" | "block"; confidenceThreshold: number };
	}): PipelineContext & {
		_fakeGithub: ReturnType<typeof createFakeGithub>;
		_fakeStore: ReturnType<typeof createFakeStore>;
	} {
		const fakeGithub = overrides?.github ?? createFakeGithub();
		const fakeStore = overrides?.store ?? createFakeStore();

		return {
			job: fakeJob,
			seed: computeSeed(fakeJob),
			github: fakeGithub,
			sandbox: overrides?.sandbox ?? createFakeSandbox(),
			llm: overrides?.llm ?? createFakeLLM(),
			store: fakeStore,
			config: overrides?.config ?? { mode: "comment", confidenceThreshold: 0.5 },
			_fakeGithub: fakeGithub,
			_fakeStore: fakeStore,
		};
	}

	it("completes with status 'complete' and detects the planted regression", async () => {
		const ctx = createContext();
		const result = await runPipeline(ctx);

		expect(result.status).toBe("complete");
		expect(result.analyzableCount).toBeGreaterThan(0);
		expect(result.changesFound).toBeGreaterThan(0);
		expect(result.changesSurfaced).toBeGreaterThan(0);
		expect(result.llmCost.calls).toBeGreaterThan(0);
		expect(ctx._fakeGithub.comments.length).toBeGreaterThan(0);
		expect(ctx._fakeGithub.comments[ctx._fakeGithub.comments.length - 1]).toContain("computeTotal");
		expect(ctx._fakeGithub.comments[ctx._fakeGithub.comments.length - 1]).toContain(
			"stopped_throwing",
		);
		expect(ctx._fakeStore.changes.length).toBeGreaterThan(0);
	});

	it("detects the intended-change discount cap fixture instead of reporting clean", async () => {
		const fakeGithub = createFakeGithub();
		fakeGithub.setDiff(INTENDED_CHANGE_DIFF);
		fakeGithub.setSources({
			head: { "src/cart.ts": INTENDED_CHANGE_HEAD_SOURCE },
			base: { "src/cart.ts": BASE_SOURCE },
		});

		const ctx = createContext({ github: fakeGithub });
		const result = await runPipeline(ctx);

		expect(result.status).toBe("complete");
		expect(result.analyzableCount).toBe(1);
		expect(result.changesFound).toBeGreaterThan(0);
		expect(result.changesSurfaced).toBeGreaterThan(0);
		expect(fakeGithub.comments[fakeGithub.comments.length - 1]).toContain("applyDiscount");
		expect(fakeGithub.comments[fakeGithub.comments.length - 1]).toContain("started_throwing");
	});

	it("produces deterministic results with same seed", async () => {
		// Run the pipeline twice with same seed — should get same structural result
		const ctx1 = createContext();
		const ctx2 = createContext();

		const result1 = await runPipeline(ctx1);
		const result2 = await runPipeline(ctx2);

		expect(result1.status).toBe(result2.status);
		expect(result1.analyzableCount).toBe(result2.analyzableCount);
		expect(result1.skippedCount).toBe(result2.skippedCount);
		expect(result1.changesFound).toBe(result2.changesFound);
		expect(result1.changesSurfaced).toBe(result2.changesSurfaced);
	});

	it("produces partial result with error comment when getDiff fails", async () => {
		const fakeGithub = createFakeGithub();
		// Override getDiff to throw
		const failingGithub: typeof fakeGithub = {
			...fakeGithub,
			async getDiff(_job: AnalysisJob): Promise<string> {
				throw new Error("GitHub API rate limited");
			},
		};

		const ctx = createContext({ github: failingGithub });
		const result = await runPipeline(ctx);

		expect(result.status).toBe("failed");
		// An error comment was posted
		expect(failingGithub.comments.length).toBeGreaterThan(0);
		expect(failingGithub.comments[failingGithub.comments.length - 1]).toContain(
			"Failed to retrieve PR diff",
		);
	});

	it("produces partial result when sandbox fails", async () => {
		const failingSandbox: SandboxPort = {
			async execute(_params: SandboxExecutionRequest): Promise<SingleExecutionResult[]> {
				throw new Error("Sandbox container crashed");
			},
			async executeDual(_params: DualExecutionRequest): Promise<DualExecutionResult> {
				throw new Error("Sandbox container crashed");
			},
		};

		const ctx = createContext({ sandbox: failingSandbox });
		const result = await runPipeline(ctx);

		expect(result.status).toBe("partial");
		expect(ctx._fakeGithub.comments.length).toBeGreaterThan(0);
		expect(ctx._fakeGithub.comments[ctx._fakeGithub.comments.length - 1]).toContain(
			"Sandbox execution failed",
		);
	});

	it("does not block merge in comment mode", async () => {
		const ctx = createContext({ config: { mode: "comment", confidenceThreshold: 0.5 } });
		await runPipeline(ctx);

		// No checks should be set in comment mode
		expect(ctx._fakeGithub.checks.length).toBe(0);
	});

	it("sets a success check in block mode when no surfaced change is labeled regression", async () => {
		const fakeStore = createFakeStore();
		fakeStore.setLabelForIdentity("test-identity", "regression");

		const ctx = createContext({
			store: fakeStore,
			config: { mode: "block", confidenceThreshold: 0.5 },
		});
		const result = await runPipeline(ctx);

		expect(result.status).toBe("complete");
		expect(ctx._fakeGithub.checks).toEqual([
			{ conclusion: "success", summary: "Plumb analysis complete" },
		]);
	});

	it("computeSeed is deterministic", () => {
		const seed1 = computeSeed(fakeJob);
		const seed2 = computeSeed(fakeJob);
		expect(seed1).toBe(seed2);
		expect(typeof seed1).toBe("number");
		expect(seed1).toBeGreaterThan(0);
	});

	it("computeSeed varies with different jobs", () => {
		const seed1 = computeSeed(fakeJob);
		const seed2 = computeSeed({ ...fakeJob, headSha: "different_sha_1234567" });
		expect(seed1).not.toBe(seed2);
	});

	it("handles graceful degradation when LLM fails", async () => {
		const failingLLM: LLMPort = {
			async generateEdgeCases(): Promise<unknown[]> {
				throw new Error("LLM unavailable");
			},
			async summarizeCluster(): Promise<string> {
				throw new Error("LLM unavailable");
			},
		};

		const ctx = createContext({ llm: failingLLM });
		const result = await runPipeline(ctx);

		// Pipeline should still complete (LLM failures are non-fatal)
		expect(["complete", "partial"]).toContain(result.status);
		expect(ctx._fakeGithub.comments.length).toBeGreaterThan(0);
	});

	it("end-to-end planted regression via direct stage execution", async () => {
		// This lower-level test pins the fixture's semantic behavior independently
		// of the worker orchestration.
		const fakeSandbox = createFakeSandbox();
		const { filterFlaky, computeDiffs, clusterAndMinimize, computeConfidence } = await import(
			"@plumb/core"
		);

		// Simulate what the pipeline does with proper sources:
		// Execute computeTotal with empty array input
		const emptyInput = [[]]; // items = []
		const baseResults = await fakeSandbox.execute({
			functionCode: BASE_SOURCE,
			functionName: "computeTotal",
			inputs: emptyInput,
		});
		const headResults = await fakeSandbox.execute({
			functionCode: HEAD_SOURCE,
			functionName: "computeTotal",
			inputs: emptyInput,
		});

		// Base throws EmptyCartError, head returns 0
		expect(baseResults[0]?.status).toBe("error");
		expect(baseResults[0]?.error?.message).toBe("EmptyCartError");
		expect(headResults[0]?.status).toBe("success");
		expect(headResults[0]?.returnValue).toBe(0);

		// Flake filter (base-vs-base should be consistent)
		const baseResults2 = await fakeSandbox.execute({
			functionCode: BASE_SOURCE,
			functionName: "computeTotal",
			inputs: emptyInput,
		});
		const toRecords2 = (results: SingleExecutionResult[]): ExecutionRecord[] =>
			results.map((r) => ({
				input: r.input,
				result: {
					status: r.status as "success" | "error" | "timeout",
					...(r.returnValue !== undefined && { returnValue: r.returnValue }),
					...(r.error && { error: r.error }),
				},
			}));
		const flakeOutput = filterFlaky({
			functionName: "computeTotal",
			baseRun1: toRecords2(baseResults),
			baseRun2: toRecords2(baseResults2),
			headRun: toRecords2(headResults),
		});

		expect(flakeOutput.flakyInputCount).toBe(0);
		expect(flakeOutput.deterministicInputs.length).toBe(1);

		// Compute diffs
		const diffs = computeDiffs(
			flakeOutput.deterministicInputs.map((e) => ({
				input: e.input,
				functionName: "computeTotal",
				baseResult: e.baseResult,
				headResult: e.headResult,
			})),
		);
		expect(diffs.length).toBe(1);
		expect(diffs[0]?.diffKind).toBe("stopped_throwing");
		expect(diffs[0]?.functionName).toBe("computeTotal");

		// Cluster
		const clusters = clusterAndMinimize(diffs);
		expect(clusters.length).toBe(1);
		expect(clusters[0]?.functionName).toBe("computeTotal");
		expect(clusters[0]?.diffKind).toBe("stopped_throwing");
	});
});
