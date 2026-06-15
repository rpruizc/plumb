/**
 * P0-13: Acceptance smoke test.
 *
 * Runs the Plumb pipeline end-to-end with fake adapters against the
 * planted-regression fixture. Verifies the core happy path:
 *   - Pipeline completes (status 'complete' or 'partial')
 *   - At least 1 behavioral change surfaced
 *   - The upserted comment mentions "computeTotal" or the behavioral change
 *
 * Run: npx tsx scripts/acceptance-test.ts
 * Exits 0 on success, 1 on failure.
 */

import { createHash } from "node:crypto";
import {
	type ClassifiedTarget,
	type ClusterData,
	type ExecutionRecord,
	type GithubPort,
	type LLMPort,
	type RepoData,
	type ReportedChangeData,
	type RunData,
	type SandboxPort,
	type StorePort,
	classifyTargets,
	clusterAndMinimize,
	computeChangeIdentity,
	computeDiffs,
	detectChanges,
	filterFlaky,
	filterNoise,
	generateInputs,
	generateReport,
	renderComment,
} from "../packages/core/src/index.js";
import type {
	AnalysisJob,
	DualExecutionRequest,
	DualExecutionResult,
	SandboxExecutionRequest,
	SingleExecutionResult,
} from "../packages/schemas/src/index.js";

// --- Fixture data ---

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

// --- Fake job ---

const fakeJob: AnalysisJob = {
	repoFullName: "test-org/plumb-demo",
	repoId: 1,
	prNumber: 1,
	headSha: "abcdef1234567890",
	baseSha: "0000000000000000",
	installationId: 1,
};

// --- Fake adapters ---

function createFakeGithub(): GithubPort & { comments: string[] } {
	const comments: string[] = [];
	return {
		comments,
		async getDiff(_job: AnalysisJob): Promise<string> {
			return PLANTED_REGRESSION_DIFF;
		},
		async upsertComment(_job: AnalysisJob, body: string): Promise<void> {
			comments.push(body);
		},
	};
}

function createFakeSandbox(): SandboxPort {
	return {
		async execute(params: SandboxExecutionRequest): Promise<SingleExecutionResult[]> {
			const { functionCode, functionName, inputs } = params;
			const isBase = functionCode.includes("EmptyCartError");

			return inputs.map((input) => {
				const items = Array.isArray(input) ? input : [];

				if (functionName === "computeTotal") {
					if (items.length === 0 && isBase) {
						return {
							input,
							status: "error" as const,
							error: { type: "Error", message: "EmptyCartError" },
							durationMs: 1,
						};
					}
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
				}

				return { input, status: "success" as const, returnValue: undefined, durationMs: 1 };
			});
		},
		async executeDual(params: DualExecutionRequest): Promise<DualExecutionResult> {
			const baseResults = await this.execute({
				functionCode: params.baseFunctionCode,
				functionName: params.functionName,
				inputs: params.inputs,
			});
			const headResults = await this.execute({
				functionCode: params.headFunctionCode,
				functionName: params.functionName,
				inputs: params.inputs,
			});
			return { functionName: params.functionName, baseResults, headResults };
		},
	};
}

function createFakeLLM(): LLMPort {
	return {
		async generateEdgeCases(_signature: string, _existingInputs: unknown[]): Promise<unknown[]> {
			return [[]];
		},
		async summarizeCluster(cluster: ClusterData): Promise<string> {
			return `${cluster.functionName} behavior changed: previously ${JSON.stringify(cluster.baseResult)}, now ${JSON.stringify(cluster.headResult)}`;
		},
	};
}

function createFakeStore(): StorePort {
	const labels = new Map<string, string>();
	return {
		async getLabels(_repoId: number, changeIdentities: string[]): Promise<Map<string, string>> {
			const result = new Map<string, string>();
			for (const id of changeIdentities) {
				const label = labels.get(id);
				if (label) result.set(id, label);
			}
			return result;
		},
		async persistRun(_run: RunData): Promise<number> {
			return 1;
		},
		async persistChanges(_runId: number, _changes: ReportedChangeData[]): Promise<void> {},
		async setLabel(
			_repoId: number,
			_changeIdentity: string,
			_label: string,
			_labeledBy: string,
		): Promise<void> {},
		async getRepo(_githubId: number): Promise<RepoData | null> {
			return null;
		},
	};
}

// --- Helpers ---

function computeSeed(job: AnalysisJob): number {
	const hash = createHash("sha256").update(`${job.repoFullName}:${job.headSha}`).digest();
	return hash.readUInt32BE(0);
}

function toRecords(results: SingleExecutionResult[]): ExecutionRecord[] {
	return results.map((r) => ({
		input: r.input,
		result: {
			status: r.status as "success" | "error" | "timeout",
			...(r.returnValue !== undefined && { returnValue: r.returnValue }),
			...(r.error && { error: r.error }),
		},
	}));
}

// --- Main acceptance test ---

interface AssertionResult {
	name: string;
	passed: boolean;
	detail?: string;
}

async function runAcceptanceTest(): Promise<AssertionResult[]> {
	const results: AssertionResult[] = [];
	const fakeGithub = createFakeGithub();
	const fakeSandbox = createFakeSandbox();
	const fakeLLM = createFakeLLM();
	const fakeStore = createFakeStore();
	const seed = computeSeed(fakeJob);
	const headSources: Record<string, string> = { "src/cart.ts": HEAD_SOURCE };

	// --- Stage 1: Detect changes ---
	const detection = detectChanges(PLANTED_REGRESSION_DIFF, headSources);
	results.push({
		name: "Detect at least 1 target from planted-regression diff",
		passed: detection.targets.length > 0,
		detail: `Found ${detection.targets.length} targets: ${detection.targets.map((t) => t.functionName).join(", ")}`,
	});

	const hasComputeTotal = detection.targets.some((t) => t.functionName === "computeTotal");
	results.push({
		name: "computeTotal detected as a target",
		passed: hasComputeTotal,
	});

	if (!hasComputeTotal) {
		// Can't continue without the target
		return results;
	}

	// --- Stage 2: Classify purity ---
	const classInputs = detection.targets.map((t) => ({
		functionName: t.functionName,
		filePath: t.filePath,
		sourceCode: headSources[t.filePath] ?? "",
	}));
	const classification = classifyTargets(classInputs);
	const analyzable = classification.targets.filter(
		(t) => t.classification === "pure" || t.classification === "nondeterministic",
	);
	results.push({
		name: "At least 1 analyzable (pure) target",
		passed: analyzable.length > 0,
		detail: `${analyzable.length} analyzable, ${classification.skippedCount} skipped`,
	});

	// --- Stage 3: Generate inputs ---
	const computeTotalTarget = detection.targets.find((t) => t.functionName === "computeTotal")!;
	const sigMatch = computeTotalTarget.signature.match(/\(([^)]*)\)/);
	const params = sigMatch?.[1]
		? sigMatch[1].split(",").map((p) => {
				const [name, ...rest] = p.trim().split(":");
				return { name: name!.trim(), typeString: rest.join(":").trim() };
			})
		: [];

	const inputResult = await generateInputs(
		{ functionName: "computeTotal", parameters: params },
		{ batchSize: 20, seed, maxLlmInputs: 5, maxDepth: 10 },
		fakeLLM,
	);
	results.push({
		name: "Input generation produces inputs",
		passed: inputResult.inputs.length > 0,
		detail: `Generated ${inputResult.inputs.length} input sets`,
	});

	// --- Stage 4: Dual execution ---
	const inputs = inputResult.inputs.map((i) => (i.length === 1 ? i[0] : i));
	const baseRun1 = await fakeSandbox.execute({
		functionCode: BASE_SOURCE,
		functionName: "computeTotal",
		inputs,
	});
	const baseRun2 = await fakeSandbox.execute({
		functionCode: BASE_SOURCE,
		functionName: "computeTotal",
		inputs,
	});
	const headRun = await fakeSandbox.execute({
		functionCode: HEAD_SOURCE,
		functionName: "computeTotal",
		inputs,
	});

	// --- Stage 5: Flake filter ---
	const flakeOutput = filterFlaky({
		functionName: "computeTotal",
		baseRun1: toRecords(baseRun1),
		baseRun2: toRecords(baseRun2),
		headRun: toRecords(headRun),
	});
	results.push({
		name: "Flake filter produces deterministic entries",
		passed: flakeOutput.deterministicInputs.length > 0,
		detail: `${flakeOutput.deterministicInputs.length} deterministic, ${flakeOutput.flakyInputCount} flaky`,
	});

	// --- Stage 6: Compute diffs ---
	const diffEntries = flakeOutput.deterministicInputs.map((entry) => ({
		input: entry.input,
		functionName: "computeTotal",
		baseResult: entry.baseResult,
		headResult: entry.headResult,
	}));
	const diffs = computeDiffs(diffEntries);
	results.push({
		name: "At least 1 behavioral diff detected",
		passed: diffs.length > 0,
		detail: `Found ${diffs.length} diffs: ${diffs.map((d) => `${d.functionName}(${d.diffKind})`).join(", ")}`,
	});

	const stoppedThrowingDiff = diffs.find(
		(d) => d.functionName === "computeTotal" && d.diffKind === "stopped_throwing",
	);
	results.push({
		name: "Planted regression classified as stopped_throwing",
		passed: stoppedThrowingDiff !== undefined,
		detail: stoppedThrowingDiff
			? "computeTotal stopped throwing EmptyCartError on empty input"
			: `Diff kinds found: ${diffs.map((d) => d.diffKind).join(", ")}`,
	});

	// --- Stage 7: Cluster and minimize ---
	const clusters = clusterAndMinimize(diffs);
	results.push({
		name: "Clustering produces at least 1 cluster",
		passed: clusters.length > 0,
		detail: `${clusters.length} clusters`,
	});

	// --- Stage 8: Generate report ---
	const reportContext = {
		repoFullName: fakeJob.repoFullName,
		prNumber: fakeJob.prNumber,
		headSha: fakeJob.headSha,
		analyzableCount: analyzable.length,
		skippedCount: classification.skippedCount,
		totalFunctions: detection.targets.length,
		seed,
	};
	const reportLLMPort = {
		async summarizeCluster(input: any) {
			const summary = await fakeLLM.summarizeCluster(input);
			return { summary, inputTokens: 10, outputTokens: 20 };
		},
	};
	const report = await generateReport(clusters, reportContext, reportLLMPort);
	results.push({
		name: "Report contains at least 1 change",
		passed: report.changes.length > 0,
		detail: `${report.changes.length} changes in report`,
	});

	// --- Stage 9: Filter noise ---
	const noiseResult = filterNoise({
		changes: report.changes,
		labels: new Map(),
		confidenceThreshold: 0.5,
	});
	results.push({
		name: "At least 1 change surfaced after noise filter",
		passed: noiseResult.surfaced.length > 0,
		detail: `${noiseResult.surfaced.length} surfaced, ${noiseResult.suppressed.length} suppressed`,
	});

	// --- Stage 10: Render comment ---
	const filteredReport = { ...report, changes: noiseResult.surfaced };
	const comment = renderComment(filteredReport);
	const mentionsComputeTotal =
		comment.toLowerCase().includes("computetotal") ||
		comment.toLowerCase().includes("compute_total") ||
		comment.toLowerCase().includes("compute total");
	results.push({
		name: "Rendered comment mentions computeTotal",
		passed: mentionsComputeTotal,
		detail: mentionsComputeTotal
			? "Comment correctly references the affected function"
			: `Comment preview: ${comment.slice(0, 200)}...`,
	});

	const mentionsPlumb = comment.includes("Plumb");
	results.push({
		name: "Rendered comment is branded (contains 'Plumb')",
		passed: mentionsPlumb,
	});

	// --- Stage 11: Upsert comment ---
	await fakeGithub.upsertComment(fakeJob, comment);
	results.push({
		name: "Comment upserted successfully",
		passed: fakeGithub.comments.length > 0,
	});

	return results;
}

// --- Runner ---

async function main() {
	console.log("Plumb Acceptance Smoke Test");
	console.log("===========================\n");

	try {
		const results = await runAcceptanceTest();
		let allPassed = true;

		for (const r of results) {
			const icon = r.passed ? "PASS" : "FAIL";
			console.log(`  [${icon}] ${r.name}`);
			if (r.detail) {
				console.log(`         ${r.detail}`);
			}
			if (!r.passed) allPassed = false;
		}

		console.log("");
		if (allPassed) {
			console.log(`All ${results.length} assertions passed.`);
			console.log("Acceptance test: SUCCESS");
			process.exit(0);
		} else {
			const failed = results.filter((r) => !r.passed);
			console.log(`${failed.length}/${results.length} assertions FAILED.`);
			console.log("Acceptance test: FAILURE");
			process.exit(1);
		}
	} catch (err) {
		console.error("\nAcceptance test crashed:", (err as Error).message);
		console.error((err as Error).stack);
		process.exit(1);
	}
}

main();
