/**
 * Types for the report generation module (P0-08).
 *
 * Produces a structured report model from behavioral clusters.
 * The LLM summarizes each cluster into a one-line description;
 * the module assembles the final AnalysisReport consumed by the PR comment renderer.
 *
 * This module is PURE: no IO. LLM calls happen externally via the LLMPort injection.
 */

import type { DiffKind } from "../diff/types.js";
import type { ExecutionRecordResult } from "../flake/types.js";

/**
 * A single reported behavioral change — one cluster summarized for the final report.
 */
export interface ReportedChange {
	id: string;
	functionName: string;
	summary: string;
	diffKind: DiffKind;
	minimalInput: unknown;
	baseResult: ExecutionRecordResult;
	headResult: ExecutionRecordResult;
	confidence: number;
	inputCount: number;
}

/**
 * The complete analysis report for a PR.
 * This is the data model — rendering to markdown/GitHub is downstream (P0-09).
 */
export interface AnalysisReport {
	repoFullName: string;
	prNumber: number;
	headSha: string;
	changes: ReportedChange[];
	analyzableCount: number;
	skippedCount: number;
	totalFunctions: number;
	seed: number;
	llmCost: LLMCost;
}

/**
 * Tracks LLM usage across all summarization calls in one report generation.
 */
export interface LLMCost {
	calls: number;
	inputTokens: number;
	outputTokens: number;
}

/**
 * Input to the report generator: metadata about the PR analysis context.
 */
export interface ReportContext {
	repoFullName: string;
	prNumber: number;
	headSha: string;
	analyzableCount: number;
	skippedCount: number;
	totalFunctions: number;
	seed: number;
}

/**
 * Extended LLMPort for report generation — adds token tracking.
 * The summarizeCluster call returns both the summary text and token usage.
 */
export interface ReportLLMPort {
	summarizeCluster(cluster: ClusterSummaryInput): Promise<LLMSummaryResult>;
}

/**
 * Input provided to the LLM for cluster summarization.
 * Contains ONLY captured artifacts — no hallucination possible.
 */
export interface ClusterSummaryInput {
	functionName: string;
	diffKind: DiffKind;
	minimalInput: unknown;
	baseResult: ExecutionRecordResult;
	headResult: ExecutionRecordResult;
	inputCount: number;
}

/**
 * Result from the LLM summarization call.
 */
export interface LLMSummaryResult {
	summary: string;
	inputTokens: number;
	outputTokens: number;
}
