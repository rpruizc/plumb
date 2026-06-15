/**
 * Input generator: main entry point for generating test inputs.
 *
 * Combines type-directed generation (fast-check) with LLM edge-case augmentation.
 * Deterministic: same seed produces identical output.
 * Pure function — LLM calls go through the injected LLMPort interface.
 */

import fc from "fast-check";
import { buildArbitrary, getBoundaryValues } from "./arbitrary-builder.js";
import { parseTypeString } from "./type-parser.js";
import { validateValue } from "./type-validator.js";
import type {
	FunctionSignature,
	InputGenConfig,
	InputGenLLMPort,
	InputGenResult,
	TypeNode,
} from "./types.js";

/**
 * Generate test inputs for a function using type-directed generation and optional LLM augmentation.
 *
 * @param signature - Function signature with parameter type information
 * @param config - Generation configuration (seed, batch size, etc.)
 * @param llmPort - Optional LLM port for edge-case generation
 * @returns InputGenResult with generated inputs and metadata
 */
export async function generateInputs(
	signature: FunctionSignature,
	config: InputGenConfig,
	llmPort?: InputGenLLMPort,
): Promise<InputGenResult> {
	const { batchSize, seed, maxLlmInputs, maxDepth } = config;

	// Parse each parameter's type string into a TypeNode
	const paramTypes: TypeNode[] = signature.parameters.map((p) =>
		parseTypeString(p.typeString, maxDepth),
	);

	// Generate type-directed inputs
	const typeDirectedInputs = generateTypeDirected(paramTypes, batchSize, seed);

	// Optionally augment with LLM edge cases
	let llmInputs: unknown[][] = [];
	let llmDiscardedCount = 0;
	let llmCallCount = 0;

	if (llmPort) {
		const llmResult = await generateLLMEdgeCases(
			signature,
			paramTypes,
			typeDirectedInputs,
			maxLlmInputs,
			llmPort,
		);
		llmInputs = llmResult.validInputs;
		llmDiscardedCount = llmResult.discardedCount;
		llmCallCount = llmResult.callCount;
	}

	// Combine: type-directed first, then LLM edge cases
	const allInputs = [...typeDirectedInputs, ...llmInputs];

	return {
		functionName: signature.functionName,
		inputs: allInputs,
		typeDirectedCount: typeDirectedInputs.length,
		llmCount: llmInputs.length,
		llmDiscardedCount,
		llmCallCount,
	};
}

/**
 * Generate type-directed inputs using fast-check arbitraries.
 * Deterministic: same seed + same types = same output.
 */
function generateTypeDirected(
	paramTypes: TypeNode[],
	batchSize: number,
	seed: number,
): unknown[][] {
	if (paramTypes.length === 0) {
		// No parameters: generate a single "call with no args"
		return [[]];
	}

	// Build a combined arbitrary for all parameters as a tuple
	const paramArbitraries = paramTypes.map((t) => buildArbitrary(t));

	// Collect boundary values first
	const boundaryInputs = generateBoundaryInputs(paramTypes);

	// Generate random inputs with fast-check using the fixed seed
	const combinedArb =
		paramArbitraries.length === 1
			? paramArbitraries[0]!.map((v) => [v])
			: fc.tuple(...paramArbitraries).map((tuple) => [...tuple]);

	// Calculate how many random samples we need (minus boundaries)
	const randomCount = Math.max(0, batchSize - boundaryInputs.length);

	const randomInputs: unknown[][] =
		randomCount > 0
			? (fc.sample(combinedArb, { numRuns: randomCount, seed }) as unknown[][])
			: [];

	// Combine boundaries + random, deduplicate by JSON serialization
	const seen = new Set<string>();
	const result: unknown[][] = [];

	for (const input of [...boundaryInputs, ...randomInputs]) {
		const key = stableSerialize(input);
		if (!seen.has(key)) {
			seen.add(key);
			result.push(input);
		}
		if (result.length >= batchSize) break;
	}

	return result;
}

/**
 * Generate boundary/edge-case inputs from the type information.
 * These always include empty arrays, zero, empty string, etc.
 */
function generateBoundaryInputs(paramTypes: TypeNode[]): unknown[][] {
	if (paramTypes.length === 1) {
		// Single parameter: boundary values are direct
		const boundaries = getBoundaryValues(paramTypes[0]!);
		return boundaries.map((b) => [b]);
	}

	// Multiple parameters: generate boundary for first param, combine with first boundary of others
	// This ensures we test at least one boundary per parameter
	const result: unknown[][] = [];

	for (let i = 0; i < paramTypes.length; i++) {
		const boundaries = getBoundaryValues(paramTypes[i]!);
		for (const boundary of boundaries) {
			const input: unknown[] = paramTypes.map((t, j) => {
				if (j === i) return boundary;
				const defaults = getBoundaryValues(t);
				return defaults.length > 0 ? defaults[0] : null;
			});
			result.push(input);
		}
	}

	return result;
}

/**
 * Generate LLM edge cases and validate them against the expected types.
 */
async function generateLLMEdgeCases(
	signature: FunctionSignature,
	paramTypes: TypeNode[],
	existingInputs: unknown[][],
	maxLlmInputs: number,
	llmPort: InputGenLLMPort,
): Promise<{ validInputs: unknown[][]; discardedCount: number; callCount: number }> {
	let callCount = 0;
	const validInputs: unknown[][] = [];
	let discardedCount = 0;

	try {
		// Build a signature string for the LLM
		const sigStr = buildSignatureString(signature);
		callCount = 1;

		const llmResults = await llmPort.generateEdgeCases(sigStr, existingInputs);

		// Validate each LLM-proposed input
		for (const proposed of llmResults) {
			if (validInputs.length >= maxLlmInputs) break;

			// LLM may return a single value or an array of param values
			const inputArgs = normalizeProposedInput(proposed, paramTypes.length);
			if (inputArgs === null) {
				discardedCount++;
				continue;
			}

			// Validate each argument against its expected type
			const valid = inputArgs.every((arg, i) => {
				if (i >= paramTypes.length) return false;
				return validateValue(arg, paramTypes[i]!);
			});

			if (valid) {
				validInputs.push(inputArgs);
			} else {
				discardedCount++;
			}
		}
	} catch {
		// LLM failures are non-fatal — we just skip LLM inputs
	}

	return { validInputs, discardedCount, callCount };
}

/**
 * Normalize a proposed input from the LLM into an array of argument values.
 */
function normalizeProposedInput(proposed: unknown, paramCount: number): unknown[] | null {
	if (paramCount === 1) {
		// Single-param functions: wrap in array if not already
		if (Array.isArray(proposed)) {
			// Could be [arg] or the arg itself is an array — disambiguate
			// If the proposed value has exactly paramCount elements and is itself an array of arrays,
			// treat it as arguments; otherwise treat the whole thing as a single argument
			if (proposed.length === 1) {
				return proposed;
			}
			// For single-param functions, the proposed value IS the argument
			return [proposed];
		}
		return [proposed];
	}

	// Multi-param: expect an array of args
	if (Array.isArray(proposed) && proposed.length === paramCount) {
		return proposed;
	}

	return null;
}

/**
 * Build a human-readable signature string for the LLM.
 */
function buildSignatureString(signature: FunctionSignature): string {
	const params = signature.parameters
		.map((p) => `${p.name}: ${p.typeString}`)
		.join(", ");
	return `${signature.functionName}(${params})`;
}

/**
 * Stable JSON serialization for deduplication.
 */
function stableSerialize(value: unknown): string {
	if (value === undefined) return "__undefined__";
	if (value === null) return "null";
	if (typeof value === "number" && Object.is(value, -0)) return "-0";
	try {
		return JSON.stringify(value, (_key, v) => {
			if (v === undefined) return "__undefined__";
			if (typeof v === "number" && Object.is(v, -0)) return "-0";
			return v;
		});
	} catch {
		return String(value);
	}
}
