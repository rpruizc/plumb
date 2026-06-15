/**
 * Input generation module — public API.
 *
 * Generates test inputs for target functions using:
 * 1. Type-directed generation (fast-check arbitraries from TS type strings)
 * 2. LLM edge-case augmentation (via injected LLMPort)
 *
 * Deterministic: same seed produces identical output.
 */

export { generateInputs } from "./generator.js";
export { parseTypeString } from "./type-parser.js";
export { buildArbitrary, getBoundaryValues } from "./arbitrary-builder.js";
export { validateValue } from "./type-validator.js";
export type {
	TypeNode,
	ObjectProperty,
	InputGenConfig,
	ParameterInfo,
	FunctionSignature,
	InputGenResult,
	InputGenLLMPort,
} from "./types.js";
export { DEFAULT_CONFIG } from "./types.js";
