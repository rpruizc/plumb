/**
 * Behavioral diff — pure module that structurally compares base vs head
 * execution results to identify behavioral differences.
 *
 * Algorithm:
 *   For each entry, compare baseResult and headResult:
 *   - Both success with same return value → no diff
 *   - Both success with different return value → value_changed
 *   - Both error with same type+message → no diff
 *   - Both error with different type or message → error_changed
 *   - One success, one error → started_throwing or stopped_throwing
 *   - One timeout, one not (or vice versa) → timeout_changed
 *
 * Special handling:
 *   - NaN === NaN for diff purposes (NaN in both → no diff)
 *   - undefined !== null (they are different values)
 *   - Deep object comparison (not reference equality)
 *
 * This module is PURE: no IO, no randomness, no time access.
 */

import type { ExecutionRecordResult } from "../flake/types.js";
import type { BehavioralDiff, DiffEntry, DiffKind } from "./types.js";

/**
 * Deep structural equality with NaN-awareness.
 * Unlike the flake filter's deepEqual, this treats NaN === NaN as true.
 */
export function deepEqualNaN(a: unknown, b: unknown): boolean {
	// Handle NaN: both NaN → equal
	if (typeof a === "number" && typeof b === "number") {
		if (Number.isNaN(a) && Number.isNaN(b)) return true;
		return a === b;
	}

	if (a === b) return true;
	if (a === null || b === null) return a === b;
	if (a === undefined || b === undefined) return a === b;

	if (typeof a !== typeof b) return false;
	if (typeof a !== "object") return false;

	// Both are objects (or arrays) at this point
	const objA = a as Record<string, unknown>;
	const objB = b as Record<string, unknown>;

	if (Array.isArray(objA) !== Array.isArray(objB)) return false;

	if (Array.isArray(objA) && Array.isArray(objB)) {
		if (objA.length !== objB.length) return false;
		for (let i = 0; i < objA.length; i++) {
			if (!deepEqualNaN(objA[i], objB[i])) return false;
		}
		return true;
	}

	const keysA = Object.keys(objA);
	const keysB = Object.keys(objB);

	if (keysA.length !== keysB.length) return false;

	for (const key of keysA) {
		if (!Object.prototype.hasOwnProperty.call(objB, key)) return false;
		if (!deepEqualNaN(objA[key], objB[key])) return false;
	}

	return true;
}

/**
 * Determine the diff kind between two execution results.
 * Returns null if results are equivalent (no diff).
 */
function classifyDiff(
	base: ExecutionRecordResult,
	head: ExecutionRecordResult,
): DiffKind | null {
	// Same status: compare payloads
	if (base.status === head.status) {
		if (base.status === "success" && head.status === "success") {
			return deepEqualNaN(base.returnValue, head.returnValue) ? null : "value_changed";
		}
		if (base.status === "error" && head.status === "error") {
			const sameError =
				base.error?.type === head.error?.type &&
				base.error?.message === head.error?.message;
			return sameError ? null : "error_changed";
		}
		// Both timeout
		return null;
	}

	// Different status: classify the transition
	if (base.status === "timeout" || head.status === "timeout") {
		return "timeout_changed";
	}

	if (base.status === "success" && head.status === "error") {
		return "started_throwing";
	}

	if (base.status === "error" && head.status === "success") {
		return "stopped_throwing";
	}

	// Fallback (should not happen with valid data)
	return "value_changed";
}

/**
 * Compute behavioral diffs for a batch of diff entries.
 *
 * Input: array of DiffEntry (one per function+input pair)
 * Output: array of BehavioralDiff for entries that have actual differences
 */
export function computeDiffs(entries: DiffEntry[]): BehavioralDiff[] {
	const diffs: BehavioralDiff[] = [];

	for (const entry of entries) {
		const kind = classifyDiff(entry.baseResult, entry.headResult);
		if (kind !== null) {
			diffs.push({
				input: entry.input,
				functionName: entry.functionName,
				diffKind: kind,
				baseResult: entry.baseResult,
				headResult: entry.headResult,
			});
		}
	}

	return diffs;
}

/**
 * Convenience: compute diffs from the flake filter output format.
 * Takes flake filter outputs (functionName + deterministicInputs) and
 * produces diffs.
 */
export function computeDiffsFromFlakeOutput(
	functionName: string,
	deterministicInputs: ReadonlyArray<{
		input: unknown;
		baseResult: ExecutionRecordResult;
		headResult: ExecutionRecordResult;
	}>,
): BehavioralDiff[] {
	const entries: DiffEntry[] = deterministicInputs.map((d) => ({
		input: d.input,
		functionName,
		baseResult: d.baseResult,
		headResult: d.headResult,
	}));
	return computeDiffs(entries);
}
