/**
 * Cluster + Minimize — pure module that groups similar behavioral diffs
 * and shrinks each cluster to a minimal reproducing input.
 *
 * Clustering strategy:
 *   Diffs are grouped by a "signature" = functionName + diffKind + structural pattern.
 *   The structural pattern captures:
 *   - For error_changed / started_throwing: the head error type
 *   - For stopped_throwing: the base error type
 *   - For value_changed: a type signature of head return value
 *   - For timeout_changed: the direction (base→timeout or timeout→head)
 *
 * Minimization strategy:
 *   Within each cluster, inputs are sorted by "complexity" (size).
 *   The simplest input that reproduces the behavioral diff is the minimal input.
 *   Complexity heuristic:
 *   - null/undefined → 0
 *   - boolean → 1
 *   - number → magnitude (abs value)
 *   - string → length
 *   - array → sum of element complexities + length
 *   - object → sum of value complexities + key count
 *
 * This module is PURE: no IO, no randomness, no time access.
 */

import type { BehavioralDiff } from "../diff/types.js";
import type { BehavioralCluster } from "./types.js";

/**
 * Compute a complexity score for a value.
 * Used to rank inputs from simplest to most complex.
 */
export function inputComplexity(value: unknown): number {
	if (value === null || value === undefined) return 0;
	if (typeof value === "boolean") return 1;
	if (typeof value === "number") {
		if (Number.isNaN(value)) return 2;
		return Math.min(Math.abs(value), 1000) + 1;
	}
	if (typeof value === "string") return value.length + 1;

	if (Array.isArray(value)) {
		let score = value.length;
		for (const item of value) {
			score += inputComplexity(item);
		}
		return score;
	}

	if (typeof value === "object") {
		const obj = value as Record<string, unknown>;
		const keys = Object.keys(obj);
		let score = keys.length;
		for (const key of keys) {
			score += inputComplexity(obj[key]);
		}
		return score;
	}

	// Fallback for unknown types
	return 10;
}

/**
 * Compute a clustering signature for a behavioral diff.
 * Diffs with the same signature belong to the same cluster.
 */
function clusterSignature(diff: BehavioralDiff): string {
	const base = diff.baseResult;
	const head = diff.headResult;

	let pattern: string;

	switch (diff.diffKind) {
		case "started_throwing":
			pattern = `throws:${head.error?.type ?? "Error"}`;
			break;
		case "stopped_throwing":
			pattern = `stops_throwing:${base.error?.type ?? "Error"}`;
			break;
		case "error_changed":
			pattern = `error:${base.error?.type ?? "?"}→${head.error?.type ?? "?"}`;
			break;
		case "timeout_changed":
			pattern = `timeout:${base.status}→${head.status}`;
			break;
		case "value_changed":
			pattern = `value:${typeSignature(base.returnValue)}→${typeSignature(head.returnValue)}`;
			break;
		default:
			pattern = "unknown";
	}

	return `${diff.functionName}::${diff.diffKind}::${pattern}`;
}

/**
 * Produce a short type signature string for a value.
 * Used for clustering value_changed diffs.
 */
function typeSignature(value: unknown): string {
	if (value === null) return "null";
	if (value === undefined) return "undefined";
	if (typeof value === "number") {
		if (Number.isNaN(value)) return "NaN";
		return "number";
	}
	if (typeof value === "string") return "string";
	if (typeof value === "boolean") return "boolean";
	if (Array.isArray(value)) return "array";
	if (typeof value === "object") return "object";
	return typeof value;
}

/**
 * Cluster behavioral diffs by similarity and minimize each cluster
 * to the simplest reproducing input.
 *
 * Input: array of BehavioralDiff objects
 * Output: array of BehavioralCluster objects
 */
export function clusterAndMinimize(diffs: BehavioralDiff[]): BehavioralCluster[] {
	if (diffs.length === 0) return [];

	// Group by signature
	const groups = new Map<string, BehavioralDiff[]>();

	for (const diff of diffs) {
		const sig = clusterSignature(diff);
		const existing = groups.get(sig);
		if (existing) {
			existing.push(diff);
		} else {
			groups.set(sig, [diff]);
		}
	}

	// For each group, find the minimal input and build the cluster
	const clusters: BehavioralCluster[] = [];
	let clusterId = 0;

	for (const [_sig, groupDiffs] of groups) {
		// Sort by complexity to find minimal input
		const sorted = [...groupDiffs].sort(
			(a, b) => inputComplexity(a.input) - inputComplexity(b.input),
		);

		const minimal = sorted[0]!;
		clusterId++;

		clusters.push({
			id: `cluster-${clusterId}`,
			functionName: minimal.functionName,
			diffKind: minimal.diffKind,
			minimalInput: minimal.input,
			baseResult: minimal.baseResult,
			headResult: minimal.headResult,
			allInputs: sorted.map((d) => d.input),
			inputCount: sorted.length,
		});
	}

	return clusters;
}
