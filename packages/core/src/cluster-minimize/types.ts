/**
 * Types for the cluster + minimize module.
 *
 * Groups similar behavioral diffs into clusters and finds the
 * minimal reproducing input for each cluster.
 */

import type { ExecutionRecordResult } from "../flake/types.js";
import type { DiffKind } from "../diff/types.js";

/**
 * A cluster of similar behavioral diffs.
 * Contains the minimal input that reproduces the behavior, along with
 * all inputs that exhibit the same behavioral change.
 */
export interface BehavioralCluster {
	id: string;
	functionName: string;
	diffKind: DiffKind;
	minimalInput: unknown;
	baseResult: ExecutionRecordResult;
	headResult: ExecutionRecordResult;
	allInputs: unknown[];
	inputCount: number;
}
