/**
 * Report Generation — P0-08
 *
 * Takes behavioral clusters (from P0-07) and produces a structured AnalysisReport.
 * The LLM (via ReportLLMPort) turns each cluster into a one-line description.
 * On LLM failure, falls back to a structured template summary.
 *
 * Pure assembly logic: this module does NOT do IO itself. The LLM calls are
 * injected via the port, and the assembly functions are pure.
 */

import type { BehavioralCluster } from "../cluster-minimize/types.js";
import type { DiffKind } from "../diff/types.js";
import type { ExecutionRecordResult } from "../flake/types.js";
import type {
	AnalysisReport,
	ClusterSummaryInput,
	LLMCost,
	LLMSummaryResult,
	ReportContext,
	ReportedChange,
	ReportLLMPort,
} from "./types.js";

/**
 * Compute a confidence score for a behavioral cluster.
 *
 * Higher confidence for:
 *   - More inputs triggering the same diff (wider evidence)
 *   - Error type changes (started_throwing / stopped_throwing)
 *   - Deterministic (not near-flaky) — by definition these already passed flake filter
 *
 * Lower confidence for:
 *   - Only 1 input triggers it
 *   - Subtle value changes
 *
 * Returns 0-1.
 */
export function computeConfidence(cluster: BehavioralCluster): number {
	let score = 0.5; // baseline

	// Evidence breadth: more inputs → higher confidence
	if (cluster.inputCount >= 5) {
		score += 0.2;
	} else if (cluster.inputCount >= 3) {
		score += 0.15;
	} else if (cluster.inputCount >= 2) {
		score += 0.1;
	} else {
		// single input — lower confidence
		score -= 0.1;
	}

	// Diff kind severity
	switch (cluster.diffKind) {
		case "started_throwing":
			score += 0.2;
			break;
		case "stopped_throwing":
			score += 0.15;
			break;
		case "error_changed":
			score += 0.1;
			break;
		case "timeout_changed":
			score += 0.1;
			break;
		case "value_changed":
			// subtle — no boost
			break;
	}

	// Clamp to [0, 1]
	return Math.max(0, Math.min(1, score));
}

/**
 * Generate a structured fallback summary when the LLM is unavailable.
 * Uses only the captured artifacts — no hallucination possible.
 */
export function fallbackSummary(input: ClusterSummaryInput): string {
	const { functionName, diffKind, minimalInput, baseResult, headResult } = input;

	const inputStr = formatValue(minimalInput);
	const baseStr = formatResult(baseResult);
	const headStr = formatResult(headResult);

	switch (diffKind) {
		case "started_throwing":
			return `When called with ${inputStr}, ${functionName} now throws ${headResult.error?.type ?? "an error"} instead of returning ${baseStr}`;
		case "stopped_throwing":
			return `When called with ${inputStr}, ${functionName} no longer throws ${baseResult.error?.type ?? "an error"} and returns ${headStr}`;
		case "error_changed":
			return `When called with ${inputStr}, ${functionName} now throws ${headResult.error?.type ?? "an error"} instead of ${baseResult.error?.type ?? "a different error"}`;
		case "timeout_changed":
			if (headResult.status === "timeout") {
				return `When called with ${inputStr}, ${functionName} now times out instead of returning ${baseStr}`;
			}
			return `When called with ${inputStr}, ${functionName} no longer times out and returns ${headStr}`;
		case "value_changed":
			return `When called with ${inputStr}, ${functionName} now returns ${headStr} instead of ${baseStr}`;
		default:
			return `When called with ${inputStr}, ${functionName} behavior changed: ${baseStr} → ${headStr}`;
	}
}

/**
 * Format a value for display in fallback summaries.
 * Truncates long values to keep summaries readable.
 */
function formatValue(value: unknown): string {
	if (value === null) return "null";
	if (value === undefined) return "undefined";

	const str = JSON.stringify(value);
	if (str.length > 60) {
		return `${str.slice(0, 57)}...`;
	}
	return str;
}

/**
 * Format an execution result for display in fallback summaries.
 */
function formatResult(result: ExecutionRecordResult): string {
	switch (result.status) {
		case "success":
			return formatValue(result.returnValue);
		case "error":
			return `${result.error?.type ?? "Error"}: ${result.error?.message ?? "unknown"}`;
		case "timeout":
			return "timeout";
		default:
			return "unknown";
	}
}

/**
 * Build a ClusterSummaryInput from a BehavioralCluster.
 * Extracts only the data needed for the LLM prompt — no excess context.
 */
function toSummaryInput(cluster: BehavioralCluster): ClusterSummaryInput {
	return {
		functionName: cluster.functionName,
		diffKind: cluster.diffKind,
		minimalInput: cluster.minimalInput,
		baseResult: cluster.baseResult,
		headResult: cluster.headResult,
		inputCount: cluster.inputCount,
	};
}

/**
 * Validate an LLM summary string. Must be a non-empty string of reasonable length.
 * If invalid, returns null so the caller uses the fallback.
 */
function validateSummary(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	if (trimmed.length === 0) return null;
	if (trimmed.length > 500) return trimmed.slice(0, 497) + "...";
	return trimmed;
}

/**
 * Generate a report from behavioral clusters using the LLM port for summarization.
 *
 * This is the main entry point for P0-08. It:
 * 1. Computes confidence scores for each cluster
 * 2. Calls the LLM port to summarize each cluster
 * 3. Falls back to structured summaries on failure
 * 4. Assembles the final AnalysisReport sorted by confidence (highest first)
 * 5. Records LLM cost
 */
export async function generateReport(
	clusters: BehavioralCluster[],
	context: ReportContext,
	llmPort: ReportLLMPort,
): Promise<AnalysisReport> {
	const cost: LLMCost = { calls: 0, inputTokens: 0, outputTokens: 0 };
	const changes: ReportedChange[] = [];

	for (const cluster of clusters) {
		const confidence = computeConfidence(cluster);
		const summaryInput = toSummaryInput(cluster);

		let summary: string;

		try {
			const result: LLMSummaryResult = await llmPort.summarizeCluster(summaryInput);
			cost.calls++;
			cost.inputTokens += result.inputTokens;
			cost.outputTokens += result.outputTokens;

			const validated = validateSummary(result.summary);
			summary = validated ?? fallbackSummary(summaryInput);
		} catch {
			// LLM outage — degrade to structured summary, no crash
			summary = fallbackSummary(summaryInput);
		}

		changes.push({
			id: cluster.id,
			functionName: cluster.functionName,
			summary,
			diffKind: cluster.diffKind,
			minimalInput: cluster.minimalInput,
			baseResult: cluster.baseResult,
			headResult: cluster.headResult,
			confidence,
			inputCount: cluster.inputCount,
		});
	}

	// Sort by confidence descending (most likely regression first)
	changes.sort((a, b) => b.confidence - a.confidence);

	return {
		repoFullName: context.repoFullName,
		prNumber: context.prNumber,
		headSha: context.headSha,
		changes,
		analyzableCount: context.analyzableCount,
		skippedCount: context.skippedCount,
		totalFunctions: context.totalFunctions,
		seed: context.seed,
		llmCost: cost,
	};
}
