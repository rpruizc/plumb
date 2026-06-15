/**
 * Types for the behavioral diff module.
 *
 * Takes flake-filtered deterministic entries and structurally compares
 * base vs head results to identify behavioral differences.
 */

import type { ExecutionRecordResult } from "../flake/types.js";

/**
 * A single entry to diff: one input with its base and head execution results.
 * This is the output format from the flake filter's deterministicInputs.
 */
export interface DiffEntry {
	input: unknown;
	functionName: string;
	baseResult: ExecutionRecordResult;
	headResult: ExecutionRecordResult;
}

/**
 * The kind of behavioral difference detected.
 */
export type DiffKind =
	| "value_changed"
	| "error_changed"
	| "started_throwing"
	| "stopped_throwing"
	| "timeout_changed";

/**
 * A detected behavioral difference between base and head for a single input.
 */
export interface BehavioralDiff {
	input: unknown;
	functionName: string;
	diffKind: DiffKind;
	baseResult: ExecutionRecordResult;
	headResult: ExecutionRecordResult;
}
