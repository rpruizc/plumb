/**
 * P0-12: End-to-end pipeline orchestrator.
 *
 * Wires all analysis stages (P0-02 through P0-11) into a single pipeline function.
 * Each stage is wrapped in error handling — failures produce partial results,
 * never a crash with no comment.
 *
 * The pipeline function is pure in shape: it accepts all dependencies as ports.
 */

import { createHash } from "node:crypto";
import {
	type AnalysisReport,
	type BehavioralCluster,
	type BehavioralDiff,
	type ClassificationInput,
	type ClassifiedTarget,
	type DiffEntry,
	type ExecutionRecord,
	type FlakeFilterInput,
	type FlakeFilterOutput,
	type FunctionSignature,
	type GithubPort,
	type InputGenConfig,
	type LLMPort,
	type ReportContext,
	type ReportLLMPort,
	type ReportedChange,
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
} from "@plumb/core";
import type { AnalysisJob, SingleExecutionResult, SourceFileMap } from "@plumb/schemas";

// --- Pipeline types ---

export interface PipelineConfig {
	mode: "comment" | "block";
	confidenceThreshold: number;
}

export interface PipelineContext {
	job: AnalysisJob;
	seed: number;
	github: GithubPort;
	sandbox: SandboxPort;
	llm: LLMPort;
	store: StorePort;
	config: PipelineConfig;
}

export interface PipelineResult {
	status: "complete" | "partial" | "failed";
	analyzableCount: number;
	skippedCount: number;
	changesFound: number;
	changesSurfaced: number;
	durationMs: number;
	llmCost: { calls: number; inputTokens: number; outputTokens: number };
}

// --- Helper: compute deterministic seed from job ---

export function computeSeed(job: AnalysisJob): number {
	const hash = createHash("sha256").update(`${job.repoFullName}:${job.headSha}`).digest();
	// Use first 4 bytes as a 32-bit integer seed
	return hash.readUInt32BE(0);
}

// --- Helper: adapt LLMPort to ReportLLMPort ---

function toReportLLMPort(llm: LLMPort): ReportLLMPort {
	return {
		async summarizeCluster(cluster) {
			const summary = await llm.summarizeCluster({
				functionName: cluster.functionName,
				minimalInput: cluster.minimalInput,
				baseResult: cluster.baseResult,
				headResult: cluster.headResult,
			});
			return {
				summary,
				inputTokens: 0,
				outputTokens: 0,
			};
		},
	};
}

// --- Helper: result signature for change identity ---

function resultSignature(result: {
	status: string;
	returnValue?: unknown;
	error?: { type: string; message: string };
}): string {
	if (result.status === "error" && result.error) {
		return `error:${result.error.type}`;
	}
	if (result.status === "timeout") {
		return "timeout";
	}
	if (result.status === "success") {
		return `success:${typeof result.returnValue}`;
	}
	return `unknown:${result.status}`;
}

// --- Main pipeline ---

export async function runPipeline(ctx: PipelineContext): Promise<PipelineResult> {
	const start = Date.now();
	const { job, seed, github, sandbox, llm, store, config } = ctx;

	let analyzableCount = 0;
	let skippedCount = 0;
	let changesFound = 0;
	let changesSurfaced = 0;
	const llmCost = { calls: 0, inputTokens: 0, outputTokens: 0 };
	const errors: string[] = [];

	try {
		// === Stage 1: getDiff ===
		let rawDiff: string;
		try {
			rawDiff = await github.getDiff(job);
		} catch (err) {
			errors.push(`getDiff failed: ${(err as Error).message}`);
			await postErrorComment(github, job, "Failed to retrieve PR diff.", errors);
			return makeResult("failed", start, {
				analyzableCount,
				skippedCount,
				changesFound,
				changesSurfaced,
				llmCost,
			});
		}

		// === Stage 2: detectChanges ===
		// Fetch head source files from GitHub for all changed TS/JS files in the diff
		let headSources: SourceFileMap;
		try {
			const changedFiles = extractChangedFilePaths(rawDiff);
			headSources = {};
			for (const filePath of changedFiles) {
				const content = await github.getFileContent(job, filePath, job.headSha);
				if (content) {
					headSources[filePath] = content;
				}
			}
		} catch {
			headSources = {};
		}

		let targets: Array<{
			filePath: string;
			functionName: string;
			signature: string;
			kind: "function" | "method";
			exportType: "named" | "default";
		}>;
		let skippedFiles: Array<{ filePath: string; reason: string }>;
		try {
			const detection = detectChanges(rawDiff, headSources);
			targets = detection.targets;
			skippedFiles = detection.skipped;
			skippedCount = skippedFiles.length;
		} catch (err) {
			errors.push(`detectChanges failed: ${(err as Error).message}`);
			await postErrorComment(github, job, "Failed to detect changes in the PR.", errors);
			return makeResult("failed", start, {
				analyzableCount,
				skippedCount,
				changesFound,
				changesSurfaced,
				llmCost,
			});
		}

		if (targets.length === 0) {
			// No analyzable targets — post a clean "no changes" comment
			await github.upsertComment(job, renderNoChangesComment(job, skippedCount));
			return makeResult("complete", start, {
				analyzableCount: 0,
				skippedCount,
				changesFound: 0,
				changesSurfaced: 0,
				llmCost,
			});
		}

		// === Stage 3: classifyPurity ===
		let analyzableTargets: ClassifiedTarget[];
		try {
			const classificationInputs: ClassificationInput[] = targets.map((t) => ({
				functionName: t.functionName,
				filePath: t.filePath,
				sourceCode: headSources[t.filePath] ?? "",
			}));
			const classification = classifyTargets(classificationInputs);
			analyzableTargets = classification.targets.filter(
				(t) => t.classification === "pure" || t.classification === "nondeterministic",
			);
			analyzableCount = analyzableTargets.length;
			skippedCount += classification.skippedCount;
		} catch (err) {
			errors.push(`classifyPurity failed: ${(err as Error).message}`);
			// Fall through with all targets as analyzable (conservative)
			analyzableTargets = targets.map((t) => ({
				functionName: t.functionName,
				filePath: t.filePath,
				classification: "pure" as const,
				reasons: ["classification failed — treated as pure"],
			}));
			analyzableCount = analyzableTargets.length;
		}

		if (analyzableTargets.length === 0) {
			await github.upsertComment(job, renderNoChangesComment(job, skippedCount));
			return makeResult("complete", start, {
				analyzableCount: 0,
				skippedCount,
				changesFound: 0,
				changesSurfaced: 0,
				llmCost,
			});
		}

		// === Stage 4: generateInputs ===
		const inputGenConfig: InputGenConfig = {
			batchSize: 20,
			seed,
			maxLlmInputs: 5,
			maxDepth: 10,
		};

		const targetInputs: Map<string, unknown[][]> = new Map();
		for (const target of analyzableTargets) {
			try {
				// Find the corresponding target from detection for the signature
				const detectedTarget = targets.find(
					(t) => t.functionName === target.functionName && t.filePath === target.filePath,
				);
				const signature: FunctionSignature = {
					functionName: target.functionName,
					parameters: parseParametersFromSignature(detectedTarget?.signature ?? ""),
				};
				const result = await generateInputs(signature, inputGenConfig, llm);
				targetInputs.set(`${target.filePath}::${target.functionName}`, result.inputs);
			} catch (err) {
				errors.push(`generateInputs failed for ${target.functionName}: ${(err as Error).message}`);
				// Use a minimal fallback input set
				targetInputs.set(`${target.filePath}::${target.functionName}`, [[]]);
			}
		}

		// === Stage 5: executeDual ===
		const flakeInputs: FlakeFilterInput[] = [];
		for (const target of analyzableTargets) {
			const key = `${target.filePath}::${target.functionName}`;
			const inputs = targetInputs.get(key) ?? [[]];

			try {
				// Get base and head function code from sources
				const headCode = headSources[target.filePath] ?? "";
				const baseCode = await github.getFileContent(job, target.filePath, job.baseSha) ?? headCode;

				// Execute base twice (for flake detection) and head once
				const baseRun1 = await sandbox.execute({
					functionCode: baseCode,
					functionName: target.functionName,
					inputs,
				});
				const baseRun2 = await sandbox.execute({
					functionCode: baseCode,
					functionName: target.functionName,
					inputs,
				});
				const headRun = await sandbox.execute({
					functionCode: headCode,
					functionName: target.functionName,
					inputs,
				});

				flakeInputs.push({
					functionName: target.functionName,
					baseRun1: toExecutionRecords(baseRun1),
					baseRun2: toExecutionRecords(baseRun2),
					headRun: toExecutionRecords(headRun),
				});
			} catch (err) {
				errors.push(`executeDual failed for ${target.functionName}: ${(err as Error).message}`);
			}
		}

		if (flakeInputs.length === 0) {
			// All executions failed
			errors.push("All sandbox executions failed");
			await postErrorComment(github, job, "Sandbox execution failed for all targets.", errors);
			return makeResult("partial", start, {
				analyzableCount,
				skippedCount,
				changesFound: 0,
				changesSurfaced: 0,
				llmCost,
			});
		}

		// === Stage 6: filterFlaky ===
		let flakeOutputs: FlakeFilterOutput[];
		try {
			flakeOutputs = flakeInputs.map(filterFlaky);
		} catch (err) {
			errors.push(`filterFlaky failed: ${(err as Error).message}`);
			await postErrorComment(github, job, "Flake filtering failed.", errors);
			return makeResult("partial", start, {
				analyzableCount,
				skippedCount,
				changesFound: 0,
				changesSurfaced: 0,
				llmCost,
			});
		}

		// === Stage 7: computeDiffs ===
		let allDiffs: BehavioralDiff[];
		try {
			const diffEntries: DiffEntry[] = [];
			for (const output of flakeOutputs) {
				for (const entry of output.deterministicInputs) {
					diffEntries.push({
						input: entry.input,
						functionName: output.functionName,
						baseResult: entry.baseResult,
						headResult: entry.headResult,
					});
				}
			}
			allDiffs = computeDiffs(diffEntries);
			changesFound = allDiffs.length;
		} catch (err) {
			errors.push(`computeDiffs failed: ${(err as Error).message}`);
			await postErrorComment(github, job, "Diff computation failed.", errors);
			return makeResult("partial", start, {
				analyzableCount,
				skippedCount,
				changesFound: 0,
				changesSurfaced: 0,
				llmCost,
			});
		}

		if (allDiffs.length === 0) {
			// No behavioral changes detected
			await github.upsertComment(job, renderNoChangesComment(job, skippedCount, analyzableCount));
			return makeResult("complete", start, {
				analyzableCount,
				skippedCount,
				changesFound: 0,
				changesSurfaced: 0,
				llmCost,
			});
		}

		// === Stage 8: clusterAndMinimize ===
		let clusters: BehavioralCluster[];
		try {
			clusters = clusterAndMinimize(allDiffs);
		} catch (err) {
			errors.push(`clusterAndMinimize failed: ${(err as Error).message}`);
			await postErrorComment(github, job, "Clustering failed.", errors);
			return makeResult("partial", start, {
				analyzableCount,
				skippedCount,
				changesFound,
				changesSurfaced: 0,
				llmCost,
			});
		}

		// === Stage 9: generateReport ===
		let report: AnalysisReport;
		try {
			const reportContext: ReportContext = {
				repoFullName: job.repoFullName,
				prNumber: job.prNumber,
				headSha: job.headSha,
				analyzableCount,
				skippedCount,
				totalFunctions: targets.length,
				seed,
			};
			report = await generateReport(clusters, reportContext, toReportLLMPort(llm));
			llmCost.calls += report.llmCost.calls;
			llmCost.inputTokens += report.llmCost.inputTokens;
			llmCost.outputTokens += report.llmCost.outputTokens;
		} catch (err) {
			errors.push(`generateReport failed: ${(err as Error).message}`);
			await postErrorComment(github, job, "Report generation failed.", errors);
			return makeResult("partial", start, {
				analyzableCount,
				skippedCount,
				changesFound,
				changesSurfaced: 0,
				llmCost,
			});
		}

		// === Stage 10: filterNoise (with label lookup from store) ===
		let surfacedChanges: ReportedChange[];
		try {
			// Compute change identities and look up labels
			const changeIdentities = report.changes.map((change) => {
				// Find the file path for this function
				const target = analyzableTargets.find((t) => t.functionName === change.functionName);
				return computeChangeIdentity({
					repoId: job.repoId,
					functionName: change.functionName,
					filePath: target?.filePath ?? "",
					diffKind: change.diffKind,
					baseResultSignature: resultSignature(change.baseResult),
					headResultSignature: resultSignature(change.headResult),
				});
			});

			const labels = await store.getLabels(job.repoId, changeIdentities);

			// Map change IDs to their identity hashes for the filter
			const labelMap = new Map<string, string>();
			for (let i = 0; i < report.changes.length; i++) {
				const change = report.changes[i]!;
				const identity = changeIdentities[i]!;
				const label = labels.get(identity);
				if (label) {
					labelMap.set(change.id, label);
				}
			}

			const noiseResult = filterNoise({
				changes: report.changes,
				labels: labelMap,
				confidenceThreshold: config.confidenceThreshold,
			});

			surfacedChanges = noiseResult.surfaced;
			changesSurfaced = surfacedChanges.length;
		} catch (err) {
			errors.push(`filterNoise failed: ${(err as Error).message}`);
			// Fallback: surface all changes from report
			surfacedChanges = report.changes;
			changesSurfaced = surfacedChanges.length;
		}

		// === Stage 11: renderComment ===
		let commentBody: string;
		try {
			// Build a filtered report for rendering
			const filteredReport: AnalysisReport = {
				...report,
				changes: surfacedChanges,
			};
			commentBody = renderComment(filteredReport);
		} catch (err) {
			errors.push(`renderComment failed: ${(err as Error).message}`);
			commentBody = renderFallbackComment(job, changesFound, errors);
		}

		// === Stage 12: upsertComment ===
		try {
			await github.upsertComment(job, commentBody);
		} catch (err) {
			errors.push(`upsertComment failed: ${(err as Error).message}`);
		}

		// === Stage 13: persistRun + persistChanges ===
		try {
			const runId = await store.persistRun({
				repoId: job.repoId,
				prNumber: job.prNumber,
				headSha: job.headSha,
				seed,
				status: errors.length > 0 ? "partial" : "complete",
				analyzableCount,
				skippedCount,
			});

			if (surfacedChanges.length > 0) {
				const changeData = surfacedChanges.map((change) => {
					const target = analyzableTargets.find((t) => t.functionName === change.functionName);
					const identity = computeChangeIdentity({
						repoId: job.repoId,
						functionName: change.functionName,
						filePath: target?.filePath ?? "",
						diffKind: change.diffKind,
						baseResultSignature: resultSignature(change.baseResult),
						headResultSignature: resultSignature(change.headResult),
					});
					return {
						changeIdentity: identity,
						functionName: change.functionName,
						diffKind: change.diffKind,
						summary: change.summary,
						minimalInput: change.minimalInput,
						baseResult: change.baseResult,
						headResult: change.headResult,
						confidence: change.confidence,
						inputCount: change.inputCount,
					};
				});
				await store.persistChanges(runId, changeData);
			}
		} catch (err) {
			errors.push(`persist failed: ${(err as Error).message}`);
		}

		// === Merge-gating (block mode) ===
		if (config.mode === "block" && surfacedChanges.length > 0) {
			try {
				// Check if any surfaced change has been labeled "regression"
				const changeIdentities = surfacedChanges.map((change) => {
					const target = analyzableTargets.find((t) => t.functionName === change.functionName);
					return computeChangeIdentity({
						repoId: job.repoId,
						functionName: change.functionName,
						filePath: target?.filePath ?? "",
						diffKind: change.diffKind,
						baseResultSignature: resultSignature(change.baseResult),
						headResultSignature: resultSignature(change.headResult),
					});
				});
				const labels = await store.getLabels(job.repoId, changeIdentities);
				const hasRegression = Array.from(labels.values()).some((l) => l === "regression");

				if (hasRegression && "setCheckStatus" in github) {
					await (github as GithubPortWithChecks).setCheckStatus(
						job,
						"failure",
						"Plumb detected a labeled regression",
					);
				} else if ("setCheckStatus" in github) {
					await (github as GithubPortWithChecks).setCheckStatus(
						job,
						"success",
						"Plumb analysis complete",
					);
				}
			} catch (err) {
				errors.push(`merge-gating failed: ${(err as Error).message}`);
			}
		}

		const status = errors.length > 0 ? "partial" : "complete";
		return makeResult(status, start, {
			analyzableCount,
			skippedCount,
			changesFound,
			changesSurfaced,
			llmCost,
		});
	} catch (err) {
		// Catastrophic failure — ensure we always post something
		errors.push(`Unhandled error: ${(err as Error).message}`);
		try {
			await postErrorComment(github, job, "Plumb encountered an unexpected error.", errors);
		} catch {
			// Can't even post a comment — nothing more we can do
		}
		return makeResult("failed", start, {
			analyzableCount,
			skippedCount,
			changesFound,
			changesSurfaced,
			llmCost,
		});
	}
}

// --- Extended GithubPort for merge-gating ---

export interface GithubPortWithChecks extends GithubPort {
	setCheckStatus(
		job: AnalysisJob,
		conclusion: "success" | "failure",
		summary: string,
	): Promise<void>;
}

// --- Helper functions ---

function makeResult(
	status: "complete" | "partial" | "failed",
	start: number,
	data: Omit<PipelineResult, "status" | "durationMs">,
): PipelineResult {
	return {
		status,
		durationMs: Date.now() - start,
		...data,
	};
}

async function postErrorComment(
	github: GithubPort,
	job: AnalysisJob,
	message: string,
	errors: string[],
): Promise<void> {
	const errorDetails =
		errors.length > 0
			? `\n\n<details><summary>Details</summary>\n\n${errors.map((e) => `- ${e}`).join("\n")}\n\n</details>`
			: "";
	await github.upsertComment(
		job,
		`**Plumb** — ${message}${errorDetails}\n\n---\n<sub>Plumb · ${job.headSha.slice(0, 7)}</sub>`,
	);
}

function renderNoChangesComment(
	job: AnalysisJob,
	skippedCount: number,
	analyzableCount?: number,
): string {
	const analyzed =
		analyzableCount !== undefined
			? `${analyzableCount} analyzable functions`
			: "no analyzable functions";
	return [
		`**Plumb** — no behavioral changes detected in ${analyzed} (${skippedCount} skipped)`,
		"",
		`---`,
		`<sub>Plumb · ${job.headSha.slice(0, 7)}</sub>`,
	].join("\n");
}

function renderFallbackComment(job: AnalysisJob, changesFound: number, errors: string[]): string {
	return [
		`**Plumb** found ${changesFound} behavioral change(s) but encountered errors rendering the full report.`,
		"",
		`<details><summary>Errors</summary>\n\n${errors.map((e) => `- ${e}`).join("\n")}\n\n</details>`,
		"",
		`---`,
		`<sub>Plumb · ${job.headSha.slice(0, 7)}</sub>`,
	].join("\n");
}

/**
 * Convert SingleExecutionResult[] from the sandbox to ExecutionRecord[]
 * for the flake filter. Handles the optional error field properly.
 */
function toExecutionRecords(results: SingleExecutionResult[]): ExecutionRecord[] {
	return results.map((r) => ({
		input: r.input,
		result: {
			status: r.status as "success" | "error" | "timeout",
			...(r.returnValue !== undefined && { returnValue: r.returnValue }),
			...(r.error && { error: r.error }),
		},
	}));
}

/**
 * Extract changed file paths from a unified diff.
 * Returns only .ts/.js files (the ones we can analyze).
 */
function extractChangedFilePaths(rawDiff: string): string[] {
	const paths: string[] = [];
	const regex = /^diff --git a\/.+ b\/(.+)$/gm;
	let match: RegExpExecArray | null;
	while ((match = regex.exec(rawDiff)) !== null) {
		const filePath = match[1]!;
		if (/\.(ts|js|tsx|jsx)$/.test(filePath) && !filePath.includes(".test.") && !filePath.includes(".spec.")) {
			paths.push(filePath);
		}
	}
	return paths;
}

/**
 * Parse parameters from a function signature string like:
 * "computeTotal(items: Item[]): number"
 */
function parseParametersFromSignature(
	signature: string,
): Array<{ name: string; typeString: string }> {
	// Extract the part between parentheses
	const match = signature.match(/\(([^)]*)\)/);
	if (!match || !match[1]) return [];

	const paramsStr = match[1].trim();
	if (!paramsStr) return [];

	// Split by comma (simplified — doesn't handle nested generics with commas)
	const params = paramsStr.split(",").map((p) => p.trim());

	return params
		.filter((p) => p.length > 0)
		.map((p) => {
			const colonIdx = p.indexOf(":");
			if (colonIdx === -1) {
				return { name: p, typeString: "unknown" };
			}
			return {
				name: p.slice(0, colonIdx).trim(),
				typeString: p.slice(colonIdx + 1).trim(),
			};
		});
}
