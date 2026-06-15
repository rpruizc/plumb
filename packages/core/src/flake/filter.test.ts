import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { deepEqual, filterFlaky, filterFlakyBatch } from "./filter.js";
import type { ExecutionRecord, ExecutionRecordResult, FlakeFilterInput } from "./types.js";

// --- Helpers ---

function successResult(value: unknown): ExecutionRecordResult {
	return { status: "success", returnValue: value };
}

function errorResult(type: string, message: string): ExecutionRecordResult {
	return { status: "error", error: { type, message } };
}

function timeoutResult(): ExecutionRecordResult {
	return { status: "timeout" };
}

function record(input: unknown, result: ExecutionRecordResult): ExecutionRecord {
	return { input, result };
}

// --- deepEqual tests ---

describe("deepEqual", () => {
	it("primitives", () => {
		expect(deepEqual(1, 1)).toBe(true);
		expect(deepEqual(1, 2)).toBe(false);
		expect(deepEqual("a", "a")).toBe(true);
		expect(deepEqual("a", "b")).toBe(false);
		expect(deepEqual(true, true)).toBe(true);
		expect(deepEqual(true, false)).toBe(false);
		expect(deepEqual(null, null)).toBe(true);
		expect(deepEqual(undefined, undefined)).toBe(true);
		expect(deepEqual(null, undefined)).toBe(false);
	});

	it("arrays", () => {
		expect(deepEqual([1, 2, 3], [1, 2, 3])).toBe(true);
		expect(deepEqual([1, 2], [1, 2, 3])).toBe(false);
		expect(deepEqual([], [])).toBe(true);
	});

	it("objects", () => {
		expect(deepEqual({ a: 1, b: 2 }, { a: 1, b: 2 })).toBe(true);
		expect(deepEqual({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
		expect(deepEqual({ a: 1 }, { a: 2 })).toBe(false);
		expect(deepEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
	});

	it("nested structures", () => {
		expect(deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
		expect(deepEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 3 }] })).toBe(false);
	});

	it("type mismatches", () => {
		expect(deepEqual(1, "1")).toBe(false);
		expect(deepEqual([], {})).toBe(false);
		expect(deepEqual(null, 0)).toBe(false);
	});
});

// --- filterFlaky tests ---

describe("filterFlaky", () => {
	it("all inputs deterministic — nothing filtered", () => {
		const input: FlakeFilterInput = {
			functionName: "add",
			baseRun1: [
				record(1, successResult(2)),
				record(2, successResult(4)),
				record(3, successResult(6)),
			],
			baseRun2: [
				record(1, successResult(2)),
				record(2, successResult(4)),
				record(3, successResult(6)),
			],
			headRun: [
				record(1, successResult(2)),
				record(2, successResult(5)),
				record(3, successResult(6)),
			],
		};

		const output = filterFlaky(input);

		expect(output.functionName).toBe("add");
		expect(output.flakyInputCount).toBe(0);
		expect(output.deterministicInputs).toHaveLength(3);
		// The second input has a head diff — retained for downstream diffing
		expect(output.deterministicInputs[1]).toEqual({
			input: 2,
			baseResult: successResult(4),
			headResult: successResult(5),
		});
	});

	it("some inputs flaky — those excluded", () => {
		const input: FlakeFilterInput = {
			functionName: "getTime",
			baseRun1: [
				record("stable", successResult(42)),
				record("flaky", successResult(1000)),
				record("also-stable", successResult("hello")),
			],
			baseRun2: [
				record("stable", successResult(42)),
				record("flaky", successResult(2000)), // different!
				record("also-stable", successResult("hello")),
			],
			headRun: [
				record("stable", successResult(42)),
				record("flaky", successResult(3000)),
				record("also-stable", successResult("hello")),
			],
		};

		const output = filterFlaky(input);

		expect(output.flakyInputCount).toBe(1);
		expect(output.deterministicInputs).toHaveLength(2);
		expect(output.deterministicInputs.map((d) => d.input)).toEqual(["stable", "also-stable"]);
	});

	it("all inputs flaky — empty result", () => {
		const input: FlakeFilterInput = {
			functionName: "random",
			baseRun1: [record(1, successResult(0.123)), record(2, successResult(0.456))],
			baseRun2: [record(1, successResult(0.789)), record(2, successResult(0.012))],
			headRun: [record(1, successResult(0.345)), record(2, successResult(0.678))],
		};

		const output = filterFlaky(input);

		expect(output.flakyInputCount).toBe(2);
		expect(output.deterministicInputs).toHaveLength(0);
	});

	it("planted regression case: deterministic diff retained", () => {
		// Simulates: a real behavioral change in head, base is consistent
		const input: FlakeFilterInput = {
			functionName: "calculateTotal",
			baseRun1: [
				record({ items: [10, 20] }, successResult(30)),
				record({ items: [5, 5, 5] }, successResult(15)),
				record({ items: [] }, successResult(0)),
			],
			baseRun2: [
				record({ items: [10, 20] }, successResult(30)),
				record({ items: [5, 5, 5] }, successResult(15)),
				record({ items: [] }, successResult(0)),
			],
			headRun: [
				record({ items: [10, 20] }, successResult(30)),
				record({ items: [5, 5, 5] }, successResult(16)), // regression!
				record({ items: [] }, successResult(0)),
			],
		};

		const output = filterFlaky(input);

		expect(output.flakyInputCount).toBe(0);
		expect(output.deterministicInputs).toHaveLength(3);
		// The regression is retained
		const regressed = output.deterministicInputs[1];
		expect(regressed?.baseResult).toEqual(successResult(15));
		expect(regressed?.headResult).toEqual(successResult(16));
	});

	it("nondeterministic fixture case: everything filtered out", () => {
		// Simulates time-utils: different timestamps each run
		const input: FlakeFilterInput = {
			functionName: "getFormattedTimestamp",
			baseRun1: [
				record(undefined, successResult("2024-01-01T12:00:00.000Z")),
				record("UTC", successResult("2024-01-01T12:00:00.000Z")),
			],
			baseRun2: [
				record(undefined, successResult("2024-01-01T12:00:01.000Z")),
				record("UTC", successResult("2024-01-01T12:00:01.000Z")),
			],
			headRun: [
				record(undefined, successResult("2024-01-01T12:00:02.000Z")),
				record("UTC", successResult("2024-01-01T12:00:02.000Z")),
			],
		};

		const output = filterFlaky(input);

		expect(output.flakyInputCount).toBe(2);
		expect(output.deterministicInputs).toHaveLength(0);
	});

	it("handles different error types as flaky", () => {
		const input: FlakeFilterInput = {
			functionName: "unstable",
			baseRun1: [record("x", errorResult("TypeError", "cannot read"))],
			baseRun2: [record("x", errorResult("RangeError", "out of bounds"))],
			headRun: [record("x", errorResult("TypeError", "cannot read"))],
		};

		const output = filterFlaky(input);

		expect(output.flakyInputCount).toBe(1);
		expect(output.deterministicInputs).toHaveLength(0);
	});

	it("handles different error messages as flaky", () => {
		const input: FlakeFilterInput = {
			functionName: "unstable",
			baseRun1: [record("x", errorResult("Error", "timeout after 100ms"))],
			baseRun2: [record("x", errorResult("Error", "timeout after 200ms"))],
			headRun: [record("x", errorResult("Error", "timeout after 150ms"))],
		};

		const output = filterFlaky(input);

		expect(output.flakyInputCount).toBe(1);
		expect(output.deterministicInputs).toHaveLength(0);
	});

	it("timeout results matching are deterministic", () => {
		const input: FlakeFilterInput = {
			functionName: "slowFn",
			baseRun1: [record("x", timeoutResult())],
			baseRun2: [record("x", timeoutResult())],
			headRun: [record("x", timeoutResult())],
		};

		const output = filterFlaky(input);

		expect(output.flakyInputCount).toBe(0);
		expect(output.deterministicInputs).toHaveLength(1);
	});

	it("input missing from baseRun2 is treated as flaky", () => {
		const input: FlakeFilterInput = {
			functionName: "fn",
			baseRun1: [record("a", successResult(1)), record("b", successResult(2))],
			baseRun2: [
				record("a", successResult(1)),
				// "b" missing from second run
			],
			headRun: [record("a", successResult(1)), record("b", successResult(2))],
		};

		const output = filterFlaky(input);

		expect(output.flakyInputCount).toBe(1);
		expect(output.deterministicInputs).toHaveLength(1);
		expect(output.deterministicInputs[0]?.input).toBe("a");
	});

	it("deterministic input missing from headRun is excluded (not counted as flaky)", () => {
		const input: FlakeFilterInput = {
			functionName: "fn",
			baseRun1: [record("a", successResult(1)), record("b", successResult(2))],
			baseRun2: [record("a", successResult(1)), record("b", successResult(2))],
			headRun: [
				record("a", successResult(1)),
				// "b" missing from head
			],
		};

		const output = filterFlaky(input);

		expect(output.flakyInputCount).toBe(0);
		expect(output.deterministicInputs).toHaveLength(1);
		expect(output.deterministicInputs[0]?.input).toBe("a");
	});

	it("complex nested inputs matched by deep equality", () => {
		const complexInput = { users: [{ id: 1, tags: ["admin"] }], limit: 10 };

		const input: FlakeFilterInput = {
			functionName: "query",
			baseRun1: [record(complexInput, successResult([{ id: 1 }]))],
			baseRun2: [record(complexInput, successResult([{ id: 1 }]))],
			headRun: [record(complexInput, successResult([{ id: 1, name: "Alice" }]))],
		};

		const output = filterFlaky(input);

		expect(output.flakyInputCount).toBe(0);
		expect(output.deterministicInputs).toHaveLength(1);
		expect(output.deterministicInputs[0]?.headResult).toEqual(
			successResult([{ id: 1, name: "Alice" }]),
		);
	});
});

// --- filterFlakyBatch tests ---

describe("filterFlakyBatch", () => {
	it("processes multiple functions", () => {
		const inputs: FlakeFilterInput[] = [
			{
				functionName: "fn1",
				baseRun1: [record(1, successResult(1))],
				baseRun2: [record(1, successResult(1))],
				headRun: [record(1, successResult(2))],
			},
			{
				functionName: "fn2",
				baseRun1: [record(1, successResult(1))],
				baseRun2: [record(1, successResult(99))], // flaky
				headRun: [record(1, successResult(2))],
			},
		];

		const outputs = filterFlakyBatch(inputs);

		expect(outputs).toHaveLength(2);
		expect(outputs[0]?.functionName).toBe("fn1");
		expect(outputs[0]?.deterministicInputs).toHaveLength(1);
		expect(outputs[1]?.functionName).toBe("fn2");
		expect(outputs[1]?.deterministicInputs).toHaveLength(0);
		expect(outputs[1]?.flakyInputCount).toBe(1);
	});
});

// --- Property tests ---

describe("property tests", () => {
	// Arbitrary for execution results
	const resultArb: fc.Arbitrary<ExecutionRecordResult> = fc.oneof(
		fc.jsonValue().map((v) => successResult(v)),
		fc
			.record({
				type: fc.string({ minLength: 1, maxLength: 20 }),
				message: fc.string({ maxLength: 50 }),
			})
			.map((e) => errorResult(e.type, e.message)),
		fc.constant(timeoutResult()),
	);

	const recordArb = (inputArb: fc.Arbitrary<unknown>): fc.Arbitrary<ExecutionRecord> =>
		fc.tuple(inputArb, resultArb).map(([input, result]) => record(input, result));

	it("filtering never adds inputs — output length <= input length", () => {
		fc.assert(
			fc.property(
				fc.array(fc.integer({ min: 0, max: 100 }), { minLength: 0, maxLength: 10 }),
				(inputIndices) => {
					// Create unique inputs
					const inputs = [...new Set(inputIndices)];

					const baseRun1 = inputs.map((i) => record(i, successResult(i * 2)));
					// Some may be flaky (different result)
					const baseRun2 = inputs.map((i) => record(i, successResult(i % 2 === 0 ? i * 2 : i * 3)));
					const headRun = inputs.map((i) => record(i, successResult(i * 2 + 1)));

					const output = filterFlaky({
						functionName: "test",
						baseRun1,
						baseRun2,
						headRun,
					});

					// Output can never have more entries than input
					expect(output.deterministicInputs.length + output.flakyInputCount).toBeLessThanOrEqual(
						baseRun1.length,
					);
					expect(output.deterministicInputs.length).toBeLessThanOrEqual(baseRun1.length);
				},
			),
			{ numRuns: 100 },
		);
	});

	it("filtering is stable — running twice gives the same result", () => {
		fc.assert(
			fc.property(
				fc.array(fc.integer({ min: 0, max: 50 }), { minLength: 1, maxLength: 8 }),
				fc.array(resultArb, { minLength: 1, maxLength: 8 }),
				(inputIndices, results) => {
					const inputs = [...new Set(inputIndices)].slice(0, results.length);
					if (inputs.length === 0) return;

					const baseRun1 = inputs.map((i, idx) => record(i, results[idx % results.length]!));
					const baseRun2 = inputs.map((i, idx) => record(i, results[(idx + 1) % results.length]!));
					const headRun = inputs.map((i, idx) => record(i, results[(idx + 2) % results.length]!));

					const filterInput: FlakeFilterInput = {
						functionName: "prop",
						baseRun1,
						baseRun2,
						headRun,
					};

					const result1 = filterFlaky(filterInput);
					const result2 = filterFlaky(filterInput);

					expect(result1).toEqual(result2);
				},
			),
			{ numRuns: 100 },
		);
	});

	it("when base runs are identical, nothing is marked flaky", () => {
		fc.assert(
			fc.property(
				fc.array(fc.tuple(fc.integer({ min: 0, max: 100 }), resultArb), {
					minLength: 1,
					maxLength: 10,
				}),
				(pairs) => {
					// Deduplicate by input
					const seen = new Set<number>();
					const unique = pairs.filter(([i]) => {
						if (seen.has(i)) return false;
						seen.add(i);
						return true;
					});

					const baseRun = unique.map(([i, r]) => record(i, r));
					const headRun = unique.map(([i, r]) => record(i, r));

					const output = filterFlaky({
						functionName: "prop",
						baseRun1: baseRun,
						baseRun2: baseRun, // identical
						headRun,
					});

					expect(output.flakyInputCount).toBe(0);
					expect(output.deterministicInputs.length).toBe(unique.length);
				},
			),
			{ numRuns: 100 },
		);
	});

	it("when base runs are completely different, all are marked flaky", () => {
		fc.assert(
			fc.property(
				fc.array(fc.integer({ min: 0, max: 50 }), { minLength: 1, maxLength: 8 }),
				(inputIndices) => {
					const inputs = [...new Set(inputIndices)];
					if (inputs.length === 0) return;

					// Ensure base results always differ
					const baseRun1 = inputs.map((i) => record(i, successResult("A")));
					const baseRun2 = inputs.map((i) => record(i, successResult("B")));
					const headRun = inputs.map((i) => record(i, successResult("C")));

					const output = filterFlaky({
						functionName: "prop",
						baseRun1,
						baseRun2,
						headRun,
					});

					expect(output.flakyInputCount).toBe(inputs.length);
					expect(output.deterministicInputs.length).toBe(0);
				},
			),
			{ numRuns: 100 },
		);
	});
});
