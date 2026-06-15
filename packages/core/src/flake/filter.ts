/**
 * Flake filter — pure module that identifies and excludes nondeterministic
 * behaviors by comparing base-vs-base execution results.
 *
 * Algorithm:
 *   1. For each input index i, compare baseRun1[i].result vs baseRun2[i].result
 *      using deep structural equality.
 *   2. If they differ → the input is flaky (nondeterministic). Exclude it.
 *   3. If they match → the input is deterministic. Keep it for diffing against head.
 *
 * This module is PURE: no IO, no randomness, no time access.
 */

import type {
	ExecutionRecord,
	ExecutionRecordResult,
	FlakeFilterInput,
	FlakeFilterOutput,
} from "./types.js";

/**
 * Deep structural equality comparison for execution results.
 * Handles nested objects, arrays, and primitives.
 */
export function deepEqual(a: unknown, b: unknown): boolean {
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
			if (!deepEqual(objA[i], objB[i])) return false;
		}
		return true;
	}

	const keysA = Object.keys(objA);
	const keysB = Object.keys(objB);

	if (keysA.length !== keysB.length) return false;

	for (const key of keysA) {
		if (!Object.prototype.hasOwnProperty.call(objB, key)) return false;
		if (!deepEqual(objA[key], objB[key])) return false;
	}

	return true;
}

/**
 * Compare two execution results for structural equality.
 */
function resultsMatch(a: ExecutionRecordResult, b: ExecutionRecordResult): boolean {
	if (a.status !== b.status) return false;

	if (a.status === "error" && b.status === "error") {
		return deepEqual(a.error, b.error);
	}

	if (a.status === "success" && b.status === "success") {
		return deepEqual(a.returnValue, b.returnValue);
	}

	// timeout vs timeout — always equal (no payload to compare)
	return true;
}

/**
 * Build a lookup map from input → ExecutionRecord for a run.
 * Uses deep equality for input matching.
 */
function buildInputMap(records: ExecutionRecord[]): ExecutionRecord[] {
	// We keep the array as-is; matching is done positionally or by input lookup.
	return records;
}

/**
 * Find the execution record in a run that matches the given input (by deep equality).
 * Returns undefined if not found.
 */
function findByInput(records: ExecutionRecord[], input: unknown): ExecutionRecord | undefined {
	return records.find((r) => deepEqual(r.input, input));
}

/**
 * Filter out nondeterministic (flaky) inputs from execution results.
 *
 * For each input present in baseRun1:
 *   - Find the corresponding result in baseRun2 (by input deep equality)
 *   - If not found in baseRun2, treat as flaky (can't confirm determinism)
 *   - If found but results differ, mark as flaky
 *   - If found and results match, keep as deterministic
 *
 * For deterministic inputs, look up the head result to produce the final output.
 * If a deterministic input has no head result, it's excluded (can't diff without head).
 */
export function filterFlaky(input: FlakeFilterInput): FlakeFilterOutput {
	const { functionName, baseRun1, baseRun2, headRun } = input;

	let flakyInputCount = 0;
	const deterministicInputs: FlakeFilterOutput["deterministicInputs"] = [];

	for (const record1 of baseRun1) {
		const record2 = findByInput(baseRun2, record1.input);

		// If not found in second run, can't confirm determinism
		if (record2 === undefined) {
			flakyInputCount++;
			continue;
		}

		// Compare base run results
		if (!resultsMatch(record1.result, record2.result)) {
			flakyInputCount++;
			continue;
		}

		// Input is deterministic — find its head result
		const headRecord = findByInput(headRun, record1.input);
		if (headRecord === undefined) {
			// No head result for this input; skip it (can't produce a diff)
			continue;
		}

		deterministicInputs.push({
			input: record1.input,
			baseResult: record1.result,
			headResult: headRecord.result,
		});
	}

	return {
		functionName,
		deterministicInputs,
		flakyInputCount,
	};
}

/**
 * Batch version: filter flaky inputs for multiple functions.
 */
export function filterFlakyBatch(inputs: FlakeFilterInput[]): FlakeFilterOutput[] {
	return inputs.map(filterFlaky);
}
