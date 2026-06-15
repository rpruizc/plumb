/**
 * Types for the input generation module.
 *
 * Input generation produces test values for each target function's parameters.
 * Two strategies: type-directed (fast-check) and LLM edge-case augmentation.
 */

import type { LLMPort } from "../ports.js";

/** Parsed representation of a TypeScript type for arbitrary building. */
export type TypeNode =
	| { kind: "primitive"; type: "number" | "string" | "boolean" | "null" | "undefined" }
	| { kind: "literal"; value: string | number | boolean }
	| { kind: "array"; element: TypeNode }
	| { kind: "object"; properties: ObjectProperty[] }
	| { kind: "union"; members: TypeNode[] }
	| { kind: "optional"; inner: TypeNode }
	| { kind: "unknown" }
	| { kind: "any" }
	| { kind: "tuple"; elements: TypeNode[] }
	| { kind: "never" };

export interface ObjectProperty {
	name: string;
	type: TypeNode;
	optional: boolean;
}

/** Configuration for input generation. */
export interface InputGenConfig {
	/** Number of type-directed inputs to generate per function. Default: 20. */
	batchSize: number;
	/** Seed for deterministic generation. */
	seed: number;
	/** Maximum number of LLM-proposed inputs per function. Default: 5. */
	maxLlmInputs: number;
	/** Maximum recursion depth for type parsing. Default: 10. */
	maxDepth: number;
}

/** A single parameter's type information. */
export interface ParameterInfo {
	name: string;
	typeString: string;
}

/** Function signature information for input generation. */
export interface FunctionSignature {
	functionName: string;
	parameters: ParameterInfo[];
}

/** Result of input generation for a single function. */
export interface InputGenResult {
	functionName: string;
	/** Generated inputs — each entry is an array of argument values (one per parameter). */
	inputs: unknown[][];
	/** Number of type-directed inputs included. */
	typeDirectedCount: number;
	/** Number of LLM-generated inputs included (after validation). */
	llmCount: number;
	/** Number of LLM-generated inputs discarded due to type validation failure. */
	llmDiscardedCount: number;
	/** Total LLM calls made. */
	llmCallCount: number;
}

/** The LLM port subset needed by input generation. */
export type InputGenLLMPort = Pick<LLMPort, "generateEdgeCases">;

/** Default configuration values. */
export const DEFAULT_CONFIG: InputGenConfig = {
	batchSize: 20,
	seed: 42,
	maxLlmInputs: 5,
	maxDepth: 10,
};
