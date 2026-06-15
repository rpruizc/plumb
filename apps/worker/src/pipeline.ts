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
	type ClusterSummaryInput,
	type DiffEntry,
	type ExecutionRecord,
	type FlakeFilterInput,
	type FlakeFilterOutput,
	type FunctionSignature,
	type GithubPort,
	type InputGenConfig,
	type LLMPort,
	type LLMSummaryResult,
	type ReportContext,
	type ReportLLMPort,
	type ReportedChange,
	type SandboxPort,
	type StorePort,
	classifyFunction,
	classifyTargets,
	clusterAndMinimize,
	computeChangeIdentity,
	computeDiffs,
	detectChanges,
	filterFlaky,
	filterNoise,
	generateInputs,
	generateReport,
	parseDiff,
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

function toReportLLMPort(
	llm: LLMPort & {
		summarizeClusterWithTokens?: (cluster: ClusterSummaryInput) => Promise<LLMSummaryResult>;
	},
): ReportLLMPort {
	return {
		async summarizeCluster(cluster) {
			// Use the new method if available
			if (llm.summarizeClusterWithTokens) {
				return await llm.summarizeClusterWithTokens(cluster);
			}
			// Fallback to old method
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
		let headSources: SourceFileMap;
		try {
			const changedFilePaths = getChangedFilePaths(rawDiff);
			headSources = await loadSourceFiles(github, job, changedFilePaths, job.headSha);
			if (Object.keys(headSources).length === 0) {
				headSources = extractHeadSourcesFromDiff(rawDiff);
			}
		} catch (err) {
			errors.push(`load head sources failed: ${(err as Error).message}`);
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
			const nondeterministicCount = classification.targets.filter(
				(t) => t.classification === "nondeterministic",
			).length;
			analyzableTargets = classification.targets.filter((t) => t.classification === "pure");
			analyzableCount = analyzableTargets.length;
			skippedCount += classification.skippedCount + nondeterministicCount;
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

		// === Stage 4: load/validate base sources ===
		let baseSources: SourceFileMap = {};
		try {
			const targetFilePaths = Array.from(
				new Set(analyzableTargets.map((target) => target.filePath)),
			);
			baseSources = await loadSourceFiles(github, job, targetFilePaths, job.baseSha);
		} catch (err) {
			errors.push(`load base sources failed: ${(err as Error).message}`);
		}

		const executableTargets: ClassifiedTarget[] = [];
		for (const target of analyzableTargets) {
			const baseCode = baseSources[target.filePath] ?? extractBaseSource(rawDiff, target.filePath);
			if (baseCode === undefined) {
				skippedCount++;
				continue;
			}

			const baseClassification = classifyFunction({
				functionName: target.functionName,
				filePath: target.filePath,
				sourceCode: baseCode,
			});
			if (baseClassification.classification !== "pure") {
				skippedCount++;
				continue;
			}

			executableTargets.push(target);
		}
		analyzableTargets = executableTargets;
		analyzableCount = analyzableTargets.length;

		if (analyzableTargets.length === 0) {
			await github.upsertComment(job, renderNoChangesComment(job, skippedCount, 0));
			return makeResult("complete", start, {
				analyzableCount: 0,
				skippedCount,
				changesFound: 0,
				changesSurfaced: 0,
				llmCost,
			});
		}

		// === Stage 5: generateInputs ===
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

		// === Stage 6: executeDual ===
		const flakeInputs: FlakeFilterInput[] = [];
		for (const target of analyzableTargets) {
			const key = `${target.filePath}::${target.functionName}`;
			const inputs = targetInputs.get(key) ?? [[]];

			try {
				const headCode = headSources[target.filePath];
				const baseCode =
					baseSources[target.filePath] ?? extractBaseSource(rawDiff, target.filePath);

				if (headCode === undefined) {
					errors.push(`executeDual skipped for ${target.functionName}: head source missing`);
					continue;
				}
				if (baseCode === undefined) {
					errors.push(`executeDual skipped for ${target.functionName}: base source missing`);
					continue;
				}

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
				const change = report.changes[i];
				const identity = changeIdentities[i];
				if (!change || !identity) {
					continue;
				}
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
		"---",
		`<sub>Plumb · ${job.headSha.slice(0, 7)}</sub>`,
	].join("\n");
}

function renderFallbackComment(job: AnalysisJob, changesFound: number, errors: string[]): string {
	return [
		`**Plumb** found ${changesFound} behavioral change(s) but encountered errors rendering the full report.`,
		"",
		`<details><summary>Errors</summary>\n\n${errors.map((e) => `- ${e}`).join("\n")}\n\n</details>`,
		"",
		"---",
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

function getChangedFilePaths(rawDiff: string): string[] {
	return Array.from(
		new Set(
			parseDiff(rawDiff)
				.map((file) => file.filePath)
				.filter(Boolean),
		),
	).sort();
}

async function loadSourceFiles(
	github: GithubPort,
	job: AnalysisJob,
	filePaths: string[],
	ref: string,
): Promise<SourceFileMap> {
	const getFileContent = github.getFileContent?.bind(github);
	if (!getFileContent) {
		return {};
	}

	const entries = await Promise.all(
		filePaths.map(async (filePath) => {
			const content = await getFileContent(job, filePath, ref);
			return [filePath, content] as const;
		}),
	);

	const sources: SourceFileMap = {};
	for (const [filePath, content] of entries) {
		if (content !== null) {
			sources[filePath] = content;
		}
	}
	return sources;
}

/**
 * Extract head source files from a unified diff.
 * Reconstructs the head version by parsing the diff hunks.
 * For the MVP, this is a simplified extraction — the real implementation
 * would fetch files from GitHub.
 */
function extractHeadSourcesFromDiff(_rawDiff: string): SourceFileMap {
	// This is a simplified approach: we can't fully reconstruct sources from diffs alone.
	// In practice, the pipeline would fetch head file contents from GitHub.
	// For now, return an empty map — the pipeline test will inject sources directly.
	return {};
}

/**
 * Extract base source code for a file by reverse-applying the diff.
 * The worker fetches base source through GithubPort when available; this fallback
 * remains for older fake adapters and intentionally returns undefined so we do
 * not compare head against itself.
 */
function extractBaseSource(_rawDiff: string, _filePath: string): string | undefined {
	return undefined;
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
