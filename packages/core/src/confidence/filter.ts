/**
 * Noise control filter (P0-11).
 *
 * Pure function that partitions reported changes into three buckets:
 * - surfaced: above confidence threshold AND not suppressed by "intended" label
 * - suppressed: matched a previously-labeled "intended" change_identity
 * - withheld: below the confidence threshold
 *
 * Order of operations:
 * 1. First, partition by confidence threshold (withheld vs candidates)
 * 2. Then, from candidates, partition by intended-label (suppressed vs surfaced)
 *
 * This ensures withheld changes are never double-counted as suppressed.
 */

import type { NoiseControlInput, NoiseControlOutput } from "./types.js";

const DEFAULT_CONFIDENCE_THRESHOLD = 0.5;

/**
 * Apply noise control to a set of reported changes.
 *
 * @param input - The changes, labels, and optional threshold
 * @returns Partitioned output with metrics
 */
export function filterNoise(input: NoiseControlInput): NoiseControlOutput {
	const { changes, labels, confidenceThreshold } = input;
	const threshold = confidenceThreshold ?? DEFAULT_CONFIDENCE_THRESHOLD;

	const totalChanges = changes.length;

	// Step 1: Confidence gating — partition into candidates (above) and withheld (below)
	const candidates = [];
	const withheld = [];

	for (const change of changes) {
		if (change.confidence >= threshold) {
			candidates.push(change);
		} else {
			withheld.push(change);
		}
	}

	// Step 2: Intended suppression — from candidates, suppress those labeled "intended"
	const surfaced = [];
	const suppressed = [];

	for (const change of candidates) {
		const label = labels.get(change.id);
		if (label === "intended") {
			suppressed.push(change);
		} else {
			surfaced.push(change);
		}
	}

	// Step 3: Compute metrics
	const suppressedCount = suppressed.length;
	const falsePositiveRate = totalChanges > 0 ? suppressedCount / totalChanges : 0;

	return {
		surfaced,
		suppressed,
		withheld,
		metrics: {
			totalChanges,
			surfacedCount: surfaced.length,
			suppressedCount,
			withheldCount: withheld.length,
			falsePositiveRate,
		},
	};
}
