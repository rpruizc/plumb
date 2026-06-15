import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildArbitrary, getBoundaryValues } from "./arbitrary-builder.js";
import { generateInputs } from "./generator.js";
import { parseTypeString } from "./type-parser.js";
import { validateValue } from "./type-validator.js";
import type { FunctionSignature, InputGenConfig, InputGenLLMPort, TypeNode } from "./types.js";

// --- Helpers ---

function makeConfig(overrides: Partial<InputGenConfig> = {}): InputGenConfig {
	return {
		batchSize: 20,
		seed: 42,
		maxLlmInputs: 5,
		maxDepth: 10,
		...overrides,
	};
}

function makeLLMPort(
	responses: unknown[] = [],
	shouldThrow = false,
): InputGenLLMPort & { callCount: number } {
	const port = {
		callCount: 0,
		async generateEdgeCases(_signature: string, _existing: unknown[]): Promise<unknown[]> {
			port.callCount++;
			if (shouldThrow) throw new Error("LLM unavailable");
			return responses;
		},
	};
	return port;
}

// --- Type parser tests ---

describe("parseTypeString", () => {
	it("parses primitive types", () => {
		expect(parseTypeString("number")).toEqual({ kind: "primitive", type: "number" });
		expect(parseTypeString("string")).toEqual({ kind: "primitive", type: "string" });
		expect(parseTypeString("boolean")).toEqual({ kind: "primitive", type: "boolean" });
		expect(parseTypeString("null")).toEqual({ kind: "primitive", type: "null" });
		expect(parseTypeString("undefined")).toEqual({ kind: "primitive", type: "undefined" });
	});

	it("parses unknown and any", () => {
		expect(parseTypeString("unknown")).toEqual({ kind: "unknown" });
		expect(parseTypeString("any")).toEqual({ kind: "any" });
	});

	it("parses array types with [] syntax", () => {
		const result = parseTypeString("number[]");
		expect(result).toEqual({ kind: "array", element: { kind: "primitive", type: "number" } });
	});

	it("parses array types with Array<T> syntax", () => {
		const result = parseTypeString("Array<string>");
		expect(result).toEqual({ kind: "array", element: { kind: "primitive", type: "string" } });
	});

	it("parses object types", () => {
		const result = parseTypeString("{ name: string; age: number }");
		expect(result).toEqual({
			kind: "object",
			properties: [
				{ name: "name", type: { kind: "primitive", type: "string" }, optional: false },
				{ name: "age", type: { kind: "primitive", type: "number" }, optional: false },
			],
		});
	});

	it("parses object types with optional properties", () => {
		const result = parseTypeString("{ id: number; label?: string }");
		expect(result).toEqual({
			kind: "object",
			properties: [
				{ name: "id", type: { kind: "primitive", type: "number" }, optional: false },
				{ name: "label", type: { kind: "primitive", type: "string" }, optional: true },
			],
		});
	});

	it("parses union types", () => {
		const result = parseTypeString("string | number");
		expect(result).toEqual({
			kind: "union",
			members: [
				{ kind: "primitive", type: "string" },
				{ kind: "primitive", type: "number" },
			],
		});
	});

	it("parses T | undefined as optional", () => {
		const result = parseTypeString("string | undefined");
		expect(result).toEqual({
			kind: "optional",
			inner: { kind: "primitive", type: "string" },
		});
	});

	it("parses nested array types", () => {
		const result = parseTypeString("string[][]");
		expect(result).toEqual({
			kind: "array",
			element: { kind: "array", element: { kind: "primitive", type: "string" } },
		});
	});

	it("parses complex nested object with array", () => {
		const result = parseTypeString("{ items: { price: number; qty: number }[] }");
		expect(result.kind).toBe("object");
		if (result.kind === "object") {
			expect(result.properties).toHaveLength(1);
			expect(result.properties[0]?.name).toBe("items");
			expect(result.properties[0]?.type.kind).toBe("array");
		}
	});

	it("handles empty string as unknown", () => {
		expect(parseTypeString("")).toEqual({ kind: "unknown" });
	});

	it("handles unrecognized types as unknown", () => {
		expect(parseTypeString("SomeCustomType")).toEqual({ kind: "unknown" });
	});
});

// --- Arbitrary builder tests ---

describe("buildArbitrary", () => {
	it("number type produces numbers", () => {
		const node: TypeNode = { kind: "primitive", type: "number" };
		const values = fc.sample(buildArbitrary(node), { numRuns: 20, seed: 1 });
		expect(values.length).toBe(20);
		for (const v of values) {
			expect(typeof v).toBe("number");
		}
	});

	it("string type produces strings", () => {
		const node: TypeNode = { kind: "primitive", type: "string" };
		const values = fc.sample(buildArbitrary(node), { numRuns: 20, seed: 1 });
		for (const v of values) {
			expect(typeof v).toBe("string");
		}
	});

	it("boolean type produces booleans", () => {
		const node: TypeNode = { kind: "primitive", type: "boolean" };
		const values = fc.sample(buildArbitrary(node), { numRuns: 20, seed: 1 });
		for (const v of values) {
			expect(typeof v).toBe("boolean");
		}
	});

	it("array type always includes empty array in batch", () => {
		const node: TypeNode = { kind: "array", element: { kind: "primitive", type: "number" } };
		// Sample enough to hit the empty array from the oneof weighting
		const values = fc.sample(buildArbitrary(node), { numRuns: 50, seed: 1 });
		const hasEmpty = values.some((v) => Array.isArray(v) && v.length === 0);
		expect(hasEmpty).toBe(true);
	});

	it("object type produces correctly shaped objects", () => {
		const node: TypeNode = {
			kind: "object",
			properties: [
				{ name: "x", type: { kind: "primitive", type: "number" }, optional: false },
				{ name: "y", type: { kind: "primitive", type: "string" }, optional: false },
			],
		};
		const values = fc.sample(buildArbitrary(node), { numRuns: 10, seed: 1 });
		for (const v of values) {
			expect(v).toBeTypeOf("object");
			expect(v).not.toBeNull();
			const obj = v as Record<string, unknown>;
			expect(typeof obj.x).toBe("number");
			expect(typeof obj.y).toBe("string");
		}
	});

	it("union type produces values from all members", () => {
		const node: TypeNode = {
			kind: "union",
			members: [
				{ kind: "primitive", type: "number" },
				{ kind: "primitive", type: "string" },
			],
		};
		const values = fc.sample(buildArbitrary(node), { numRuns: 50, seed: 1 });
		const hasNumber = values.some((v) => typeof v === "number");
		const hasString = values.some((v) => typeof v === "string");
		expect(hasNumber).toBe(true);
		expect(hasString).toBe(true);
	});

	it("recursive types terminate without stack overflow", () => {
		// Simulate a recursive type by building deeply nested arrays
		const deepNode: TypeNode = {
			kind: "array",
			element: {
				kind: "array",
				element: {
					kind: "array",
					element: {
						kind: "array",
						element: {
							kind: "array",
							element: {
								kind: "array",
								element: { kind: "primitive", type: "number" },
							},
						},
					},
				},
			},
		};
		// Should not throw
		const values = fc.sample(buildArbitrary(deepNode, 0, 5), { numRuns: 5, seed: 1 });
		expect(values.length).toBe(5);
	});
});

// --- Generator tests ---

describe("generateInputs", () => {
	it("deterministic: same seed produces identical batch", async () => {
		const sig: FunctionSignature = {
			functionName: "add",
			parameters: [
				{ name: "a", typeString: "number" },
				{ name: "b", typeString: "number" },
			],
		};
		const config = makeConfig({ seed: 123 });

		const result1 = await generateInputs(sig, config);
		const result2 = await generateInputs(sig, config);

		expect(result1.inputs).toEqual(result2.inputs);
		expect(result1.typeDirectedCount).toBe(result2.typeDirectedCount);
	});

	it("different seeds produce different batches", async () => {
		const sig: FunctionSignature = {
			functionName: "add",
			parameters: [{ name: "a", typeString: "number" }],
		};

		const result1 = await generateInputs(sig, makeConfig({ seed: 1 }));
		const result2 = await generateInputs(sig, makeConfig({ seed: 999 }));

		// With different seeds, at least some values should differ
		const json1 = JSON.stringify(result1.inputs);
		const json2 = JSON.stringify(result2.inputs);
		expect(json1).not.toBe(json2);
	});

	it("batch for Item[] includes empty array (planted_regression trigger)", async () => {
		const sig: FunctionSignature = {
			functionName: "computeTotal",
			parameters: [
				{
					name: "items",
					typeString: "{ price: number; qty: number }[]",
				},
			],
		};
		const config = makeConfig({ seed: 42 });

		const result = await generateInputs(sig, config);

		// Find the empty array input
		const hasEmptyArray = result.inputs.some((args) => {
			// args[0] should be the items parameter — check if it's []
			return Array.isArray(args[0]) && (args[0] as unknown[]).length === 0;
		});

		expect(hasEmptyArray).toBe(true);
	});

	it("batch for applyDiscount includes the 50-to-100 cap boundary", async () => {
		const sig: FunctionSignature = {
			functionName: "applyDiscount",
			parameters: [
				{ name: "total", typeString: "number" },
				{ name: "discountPercent", typeString: "number" },
			],
		};
		const config = makeConfig({ batchSize: 30, seed: 42 });

		const result = await generateInputs(sig, config);

		expect(result.inputs.some((args) => args[1] === 51 || args[1] === 100)).toBe(true);
	});

	it("generates correct number of inputs (up to batchSize)", async () => {
		const sig: FunctionSignature = {
			functionName: "fn",
			parameters: [{ name: "x", typeString: "number" }],
		};
		const config = makeConfig({ batchSize: 15, seed: 42 });

		const result = await generateInputs(sig, config);

		expect(result.inputs.length).toBeLessThanOrEqual(15);
		expect(result.inputs.length).toBeGreaterThan(0);
	});

	it("handles functions with no parameters", async () => {
		const sig: FunctionSignature = {
			functionName: "getTimestamp",
			parameters: [],
		};
		const config = makeConfig();

		const result = await generateInputs(sig, config);

		expect(result.inputs).toEqual([[]]);
	});
});

// --- LLM integration tests ---

describe("LLM edge-case augmentation", () => {
	it("includes valid LLM inputs in the batch", async () => {
		const sig: FunctionSignature = {
			functionName: "process",
			parameters: [{ name: "x", typeString: "number" }],
		};
		const config = makeConfig({ seed: 42 });
		const llmPort = makeLLMPort([42, -1, 0, 100, 999]);

		const result = await generateInputs(sig, config, llmPort);

		expect(result.llmCount).toBeGreaterThan(0);
		expect(result.llmCallCount).toBe(1);
		// Check that LLM-provided values are in the result
		const allValues = result.inputs.map((args) => args[0]);
		expect(allValues).toContain(42);
	});

	it("discards LLM inputs that fail type validation", async () => {
		const sig: FunctionSignature = {
			functionName: "process",
			parameters: [{ name: "x", typeString: "number" }],
		};
		const config = makeConfig({ seed: 42 });
		// Mix of valid (numbers) and invalid (strings, objects)
		const llmPort = makeLLMPort([42, "not_a_number", { invalid: true }, 7, null]);

		const result = await generateInputs(sig, config, llmPort);

		// 42 and 7 are valid; "not_a_number", {invalid: true}, null are not numbers
		expect(result.llmCount).toBe(2);
		expect(result.llmDiscardedCount).toBe(3);
	});

	it("caps LLM inputs at maxLlmInputs", async () => {
		const sig: FunctionSignature = {
			functionName: "fn",
			parameters: [{ name: "x", typeString: "number" }],
		};
		const config = makeConfig({ maxLlmInputs: 3 });
		const llmPort = makeLLMPort([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

		const result = await generateInputs(sig, config, llmPort);

		expect(result.llmCount).toBeLessThanOrEqual(3);
	});

	it("handles LLM port failure gracefully", async () => {
		const sig: FunctionSignature = {
			functionName: "fn",
			parameters: [{ name: "x", typeString: "number" }],
		};
		const config = makeConfig();
		const llmPort = makeLLMPort([], true); // throws

		const result = await generateInputs(sig, config, llmPort);

		// Should still have type-directed inputs
		expect(result.inputs.length).toBeGreaterThan(0);
		expect(result.llmCount).toBe(0);
		expect(result.llmCallCount).toBe(1);
	});

	it("LLM cost is tracked", async () => {
		const sig: FunctionSignature = {
			functionName: "fn",
			parameters: [{ name: "x", typeString: "string" }],
		};
		const config = makeConfig();
		const llmPort = makeLLMPort(["hello", "world"]);

		const result = await generateInputs(sig, config, llmPort);

		expect(result.llmCallCount).toBe(1);
		expect(llmPort.callCount).toBe(1);
	});
});

// --- Type validator tests ---

describe("validateValue", () => {
	it("validates primitives correctly", () => {
		expect(validateValue(42, { kind: "primitive", type: "number" })).toBe(true);
		expect(validateValue("hi", { kind: "primitive", type: "number" })).toBe(false);
		expect(validateValue("hi", { kind: "primitive", type: "string" })).toBe(true);
		expect(validateValue(true, { kind: "primitive", type: "boolean" })).toBe(true);
		expect(validateValue(null, { kind: "primitive", type: "null" })).toBe(true);
		expect(validateValue(undefined, { kind: "primitive", type: "undefined" })).toBe(true);
	});

	it("validates arrays correctly", () => {
		const arrayNode: TypeNode = { kind: "array", element: { kind: "primitive", type: "number" } };
		expect(validateValue([1, 2, 3], arrayNode)).toBe(true);
		expect(validateValue([], arrayNode)).toBe(true);
		expect(validateValue([1, "two"], arrayNode)).toBe(false);
		expect(validateValue("not_array", arrayNode)).toBe(false);
	});

	it("validates objects correctly", () => {
		const objNode: TypeNode = {
			kind: "object",
			properties: [{ name: "x", type: { kind: "primitive", type: "number" }, optional: false }],
		};
		expect(validateValue({ x: 1 }, objNode)).toBe(true);
		expect(validateValue({ x: "str" }, objNode)).toBe(false);
		expect(validateValue({}, objNode)).toBe(false);
	});

	it("validates optional properties correctly", () => {
		const objNode: TypeNode = {
			kind: "object",
			properties: [{ name: "x", type: { kind: "primitive", type: "number" }, optional: true }],
		};
		expect(validateValue({}, objNode)).toBe(true);
		expect(validateValue({ x: 5 }, objNode)).toBe(true);
		expect(validateValue({ x: "bad" }, objNode)).toBe(false);
	});

	it("validates union types correctly", () => {
		const unionNode: TypeNode = {
			kind: "union",
			members: [
				{ kind: "primitive", type: "string" },
				{ kind: "primitive", type: "number" },
			],
		};
		expect(validateValue("hello", unionNode)).toBe(true);
		expect(validateValue(42, unionNode)).toBe(true);
		expect(validateValue(true, unionNode)).toBe(false);
	});

	it("validates optional (T | undefined) correctly", () => {
		const optNode: TypeNode = { kind: "optional", inner: { kind: "primitive", type: "string" } };
		expect(validateValue("hello", optNode)).toBe(true);
		expect(validateValue(undefined, optNode)).toBe(true);
		expect(validateValue(42, optNode)).toBe(false);
	});

	it("unknown/any accepts everything", () => {
		expect(validateValue(42, { kind: "unknown" })).toBe(true);
		expect(validateValue("x", { kind: "any" })).toBe(true);
		expect(validateValue(null, { kind: "unknown" })).toBe(true);
	});
});

// --- Property tests ---

describe("property tests", () => {
	it("all generated inputs for number type pass runtime type checking", () => {
		const node = parseTypeString("number");
		fc.assert(
			fc.property(buildArbitrary(node) as fc.Arbitrary<unknown>, (value) => {
				expect(validateValue(value, node)).toBe(true);
			}),
			{ numRuns: 100, seed: 42 },
		);
	});

	it("all generated inputs for string type pass runtime type checking", () => {
		const node = parseTypeString("string");
		fc.assert(
			fc.property(buildArbitrary(node) as fc.Arbitrary<unknown>, (value) => {
				expect(validateValue(value, node)).toBe(true);
			}),
			{ numRuns: 100, seed: 42 },
		);
	});

	it("all generated inputs for boolean type pass runtime type checking", () => {
		const node = parseTypeString("boolean");
		fc.assert(
			fc.property(buildArbitrary(node) as fc.Arbitrary<unknown>, (value) => {
				expect(validateValue(value, node)).toBe(true);
			}),
			{ numRuns: 100, seed: 42 },
		);
	});

	it("all generated inputs for array type pass runtime type checking", () => {
		const node = parseTypeString("number[]");
		fc.assert(
			fc.property(buildArbitrary(node) as fc.Arbitrary<unknown>, (value) => {
				expect(validateValue(value, node)).toBe(true);
			}),
			{ numRuns: 100, seed: 42 },
		);
	});

	it("all generated inputs for object type pass runtime type checking", () => {
		const node = parseTypeString("{ name: string; age: number }");
		fc.assert(
			fc.property(buildArbitrary(node) as fc.Arbitrary<unknown>, (value) => {
				expect(validateValue(value, node)).toBe(true);
			}),
			{ numRuns: 100, seed: 42 },
		);
	});

	it("all generated inputs for union type pass runtime type checking", () => {
		const node = parseTypeString("string | number | boolean");
		fc.assert(
			fc.property(buildArbitrary(node) as fc.Arbitrary<unknown>, (value) => {
				expect(validateValue(value, node)).toBe(true);
			}),
			{ numRuns: 100, seed: 42 },
		);
	});

	it("all generated inputs for optional type pass runtime type checking", () => {
		const node = parseTypeString("number | undefined");
		fc.assert(
			fc.property(buildArbitrary(node) as fc.Arbitrary<unknown>, (value) => {
				expect(validateValue(value, node)).toBe(true);
			}),
			{ numRuns: 100, seed: 42 },
		);
	});

	it("all generated inputs for complex type pass runtime type checking", () => {
		const node = parseTypeString("{ items: { price: number; qty: number }[] }");
		fc.assert(
			fc.property(buildArbitrary(node) as fc.Arbitrary<unknown>, (value) => {
				expect(validateValue(value, node)).toBe(true);
			}),
			{ numRuns: 50, seed: 42 },
		);
	});

	it("determinism: generateInputs produces same result for same seed (property)", async () => {
		await fc.assert(
			fc.asyncProperty(fc.integer({ min: 0, max: 10000 }), async (seed) => {
				const sig: FunctionSignature = {
					functionName: "fn",
					parameters: [{ name: "x", typeString: "number" }],
				};
				const config = makeConfig({ seed, batchSize: 10 });
				const r1 = await generateInputs(sig, config);
				const r2 = await generateInputs(sig, config);
				expect(r1.inputs).toEqual(r2.inputs);
			}),
			{ numRuns: 20, seed: 42 },
		);
	});
});

// --- Boundary value tests ---

describe("getBoundaryValues", () => {
	it("number boundaries include 0", () => {
		const boundaries = getBoundaryValues({ kind: "primitive", type: "number" });
		expect(boundaries).toContain(0);
	});

	it("string boundaries include empty string", () => {
		const boundaries = getBoundaryValues({ kind: "primitive", type: "string" });
		expect(boundaries).toContain("");
	});

	it("array boundaries include empty array", () => {
		const node: TypeNode = { kind: "array", element: { kind: "primitive", type: "number" } };
		const boundaries = getBoundaryValues(node);
		expect(boundaries).toContainEqual([]);
	});

	it("optional boundaries include undefined", () => {
		const node: TypeNode = { kind: "optional", inner: { kind: "primitive", type: "string" } };
		const boundaries = getBoundaryValues(node);
		expect(boundaries).toContain(undefined);
	});
});
