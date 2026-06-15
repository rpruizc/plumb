/**
 * Types for the flake (nondeterminism) filter.
 *
 * An ExecutionRecord pairs an input with its execution result.
 * The filter takes two base runs + one head run and identifies
 * which inputs are deterministic (safe to diff) vs flaky (must exclude).
 */

export interface ExecutionRecordResult {
	status: "success" | "error" | "timeout";
	returnValue?: unknown;
	error?: { type: string; message: string };
}

export interface ExecutionRecord {
	input: unknown;
	result: ExecutionRecordResult;
}

export interface FlakeFilterInput {
	functionName: string;
	baseRun1: ExecutionRecord[];
	baseRun2: ExecutionRecord[];
	headRun: ExecutionRecord[];
}

export interface DeterministicEntry {
	input: unknown;
	baseResult: ExecutionRecordResult;
	headResult: ExecutionRecordResult;
}

export interface FlakeFilterOutput {
	functionName: string;
	deterministicInputs: DeterministicEntry[];
	flakyInputCount: number;
}
