/**
 * Types for the noise control module (P0-11).
 *
 * Filters the final report to suppress noise:
 * 1. Confidence gating — only surfaces diffs above a configurable threshold
 * 2. Intended suppression — suppresses diffs matching previously-labeled "intended" changes
 *
 * This module is PURE: no IO, no store access.
 * Labels are passed in, already retrieved from the store.
 */

import type { ReportedChange } from "../report/types.js";

/**
 * Input to the noise control filter.
 */
export interface NoiseControlInput {
	/** All reported changes from the analysis */
	changes: ReportedChange[];
	/** Map of changeIdentity → label ('intended' | 'regression') from the store */
	labels: Map<string, string>;
	/** Confidence threshold (0-1). Only changes >= this are surfaced. Default 0.5 */
	confidenceThreshold?: number;
}

/**
 * Output from the noise control filter.
 */
export interface NoiseControlOutput {
	/** Changes that pass both gates (above threshold AND not intended-suppressed) */
	surfaced: ReportedChange[];
	/** Changes suppressed because they were previously labeled "intended" */
	suppressed: ReportedChange[];
	/** Changes below the confidence threshold (regardless of label) */
	withheld: ReportedChange[];
	/** Aggregate metrics for monitoring */
	metrics: NoiseControlMetrics;
}

/**
 * Metrics produced by the noise control filter.
 */
export interface NoiseControlMetrics {
	totalChanges: number;
	surfacedCount: number;
	suppressedCount: number;
	withheldCount: number;
	/**
	 * Approximate false-positive rate: suppressed / total.
	 * Changes labeled "intended" are treated as past false positives.
	 * Returns 0 when totalChanges is 0.
	 */
	falsePositiveRate: number;
}
