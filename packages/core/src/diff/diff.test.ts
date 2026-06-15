import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { computeDiffs, computeDiffsFromFlakeOutput, deepEqualNaN } from "./diff.js";
import type { DiffEntry, BehavioralDiff } from "./types.js";
import type { ExecutionRecordResult } from "../flake/types.js";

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

function entry(
	input: unknown,
	functionName: string,
	baseResult: ExecutionRecordResult,
	headResult: ExecutionRecordResult,
): DiffEntry {
	return { input, functionName, baseResult, headResult };
}

// --- deepEqualNaN tests ---

describe("deepEqualNaN", () => {
	it("primitives", () => {
		expect(deepEqualNaN(1, 1)).toBe(true);
		expect(deepEqualNaN(1, 2)).toBe(false);
		expect(deepEqualNaN("a", "a")).toBe(true);
		expect(deepEqualNaN(null, null)).toBe(true);
		expect(deepEqualNaN(undefined, undefined)).toBe(true);
	});

	it("NaN handling: NaN in both → equal", () => {
		expect(deepEqualNaN(NaN, NaN)).toBe(true);
	});

	it("NaN handling: NaN vs number → not equal", () => {
		expect(deepEqualNaN(NaN, 0)).toBe(false);
		expect(deepEqualNaN(NaN, 42)).toBe(false);
		expect(deepEqualNaN(42, NaN)).toBe(false);
	});

	it("null vs undefined → not equal", () => {
		expect(deepEqualNaN(null, undefined)).toBe(false);
		expect(deepEqualNaN(undefined, null)).toBe(false);
	});

	it("deep objects", () => {
		expect(deepEqualNaN({ a: 1, b: [2, 3] }, { a: 1, b: [2, 3] })).toBe(true);
		expect(deepEqualNaN({ a: 1, b: [2, 3] }, { a: 1, b: [2, 4] })).toBe(false);
	});

	it("NaN inside objects", () => {
		expect(deepEqualNaN({ x: NaN }, { x: NaN })).toBe(true);
		expect(deepEqualNaN({ x: NaN }, { x: 0 })).toBe(false);
	});

	it("arrays with NaN", () => {
		expect(deepEqualNaN([1, NaN, 3], [1, NaN, 3])).toBe(true);
		expect(deepEqualNaN([1, NaN, 3], [1, 0, 3])).toBe(false);
	});
});

// --- computeDiffs tests ---

describe("computeDiffs", () => {
	it("identical base/head results → zero diffs", () => {
		const entries: DiffEntry[] = [
			entry(1, "fn", successResult(42), successResult(42)),
			entry(2, "fn", successResult("hello"), successResult("hello")),
			entry(3, "fn", errorResult("TypeError", "bad"), errorResult("TypeError", "bad")),
			entry(4, "fn", timeoutResult(), timeoutResult()),
		];

		const diffs = computeDiffs(entries);
		expect(diffs).toHaveLength(0);
	});

	it("different return values → value_changed", () => {
		const entries: DiffEntry[] = [
			entry(1, "add", successResult(10), successResult(11)),
		];

		const diffs = computeDiffs(entries);
		expect(diffs).toHaveLength(1);
		expect(diffs[0]!.diffKind).toBe("value_changed");
		expect(diffs[0]!.input).toBe(1);
		expect(diffs[0]!.functionName).toBe("add");
	});

	it("one throws, one returns → started_throwing", () => {
		const entries: DiffEntry[] = [
			entry("x", "fn", successResult(5), errorResult("RangeError", "out of bounds")),
		];

		const diffs = computeDiffs(entries);
		expect(diffs).toHaveLength(1);
		expect(diffs[0]!.diffKind).toBe("started_throwing");
	});

	it("one throws, one returns → stopped_throwing", () => {
		const entries: DiffEntry[] = [
			entry("x", "fn", errorResult("TypeError", "cannot read"), successResult(42)),
		];

		const diffs = computeDiffs(entries);
		expect(diffs).toHaveLength(1);
		expect(diffs[0]!.diffKind).toBe("stopped_throwing");
	});

	it("different error type → error_changed", () => {
		const entries: DiffEntry[] = [
			entry("x", "fn", errorResult("TypeError", "bad"), errorResult("RangeError", "out")),
		];

		const diffs = computeDiffs(entries);
		expect(diffs).toHaveLength(1);
		expect(diffs[0]!.diffKind).toBe("error_changed");
	});

	it("different error message (same type) → error_changed", () => {
		const entries: DiffEntry[] = [
			entry("x", "fn", errorResult("Error", "msg1"), errorResult("Error", "msg2")),
		];

		const diffs = computeDiffs(entries);
		expect(diffs).toHaveLength(1);
		expect(diffs[0]!.diffKind).toBe("error_changed");
	});

	it("NaN in both → no diff", () => {
		const entries: DiffEntry[] = [
			entry("x", "fn", successResult(NaN), successResult(NaN)),
		];

		const diffs = computeDiffs(entries);
		expect(diffs).toHaveLength(0);
	});

	it("NaN vs number → diff detected", () => {
		const entries: DiffEntry[] = [
			entry("x", "fn", successResult(NaN), successResult(42)),
		];

		const diffs = computeDiffs(entries);
		expect(diffs).toHaveLength(1);
		expect(diffs[0]!.diffKind).toBe("value_changed");
	});

	it("null vs undefined → diff detected", () => {
		const entries: DiffEntry[] = [
			entry("x", "fn", successResult(null), successResult(undefined)),
		];

		const diffs = computeDiffs(entries);
		expect(diffs).toHaveLength(1);
		expect(diffs[0]!.diffKind).toBe("value_changed");
	});

	it("deep object comparison works", () => {
		const entries: DiffEntry[] = [
			entry("x", "fn", successResult({ a: [1, 2] }), successResult({ a: [1, 2] })),
		];
		expect(computeDiffs(entries)).toHaveLength(0);

		const entries2: DiffEntry[] = [
			entry("x", "fn", successResult({ a: [1, 2] }), successResult({ a: [1, 3] })),
		];
		expect(computeDiffs(entries2)).toHaveLength(1);
	});

	it("timeout changed — base succeeds, head times out", () => {
		const entries: DiffEntry[] = [
			entry("x", "fn", successResult(1), timeoutResult()),
		];

		const diffs = computeDiffs(entries);
		expect(diffs).toHaveLength(1);
		expect(diffs[0]!.diffKind).toBe("timeout_changed");
	});

	it("timeout changed — base times out, head succeeds", () => {
		const entries: DiffEntry[] = [
			entry("x", "fn", timeoutResult(), successResult(1)),
		];

		const diffs = computeDiffs(entries);
		expect(diffs).toHaveLength(1);
		expect(diffs[0]!.diffKind).toBe("timeout_changed");
	});

	it("timeout changed — base errors, head times out", () => {
		const entries: DiffEntry[] = [
			entry("x", "fn", errorResult("Error", "oops"), timeoutResult()),
		];

		const diffs = computeDiffs(entries);
		expect(diffs).toHaveLength(1);
		expect(diffs[0]!.diffKind).toBe("timeout_changed");
	});

	it("mixed entries — only returns diffs for differing ones", () => {
		const entries: DiffEntry[] = [
			entry(1, "fn", successResult(10), successResult(10)), // same
			entry(2, "fn", successResult(20), successResult(21)), // diff
			entry(3, "fn", errorResult("E", "m"), errorResult("E", "m")), // same
			entry(4, "fn", successResult(5), errorResult("E", "m")), // diff
		];

		const diffs = computeDiffs(entries);
		expect(diffs).toHaveLength(2);
		expect(diffs[0]!.input).toBe(2);
		expect(diffs[1]!.input).toBe(4);
	});
});

// --- computeDiffsFromFlakeOutput tests ---

describe("computeDiffsFromFlakeOutput", () => {
	it("converts flake output format to diffs", () => {
		const deterministicInputs = [
			{ input: 1, baseResult: successResult(10), headResult: successResult(11) },
			{ input: 2, baseResult: successResult(20), headResult: successResult(20) },
		];

		const diffs = computeDiffsFromFlakeOutput("calc", deterministicInputs);
		expect(diffs).toHaveLength(1);
		expect(diffs[0]!.functionName).toBe("calc");
		expect(diffs[0]!.input).toBe(1);
	});
});

// --- Property tests ---

describe("property tests", () => {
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

	it("RELEASE-BLOCKING: identical results ⇒ zero diffs (false-positive guard)", () => {
		fc.assert(
			fc.property(
				fc.array(
					fc.tuple(fc.jsonValue(), resultArb).map(([input, result]) =>
						entry(input, "fn", result, result),
					),
					{ minLength: 0, maxLength: 20 },
				),
				(entries) => {
					const diffs = computeDiffs(entries);
					expect(diffs).toHaveLength(0);
				},
			),
			{ numRuns: 200 },
		);
	});

	it("if base !== head (different status), a diff is always produced", () => {
		fc.assert(
			fc.property(
				fc.jsonValue(),
				fc.string({ minLength: 1, maxLength: 10 }),
				(input, fnName) => {
					// success vs error → always a diff
					const entries: DiffEntry[] = [
						entry(input, fnName, successResult(42), errorResult("Error", "fail")),
					];
					const diffs = computeDiffs(entries);
					expect(diffs).toHaveLength(1);
				},
			),
			{ numRuns: 100 },
		);
	});

	it("diff count is always <= entry count", () => {
		fc.assert(
			fc.property(
				fc.array(
					fc.tuple(fc.jsonValue(), resultArb, resultArb).map(([input, base, head]) =>
						entry(input, "fn", base, head),
					),
					{ minLength: 0, maxLength: 20 },
				),
				(entries) => {
					const diffs = computeDiffs(entries);
					expect(diffs.length).toBeLessThanOrEqual(entries.length);
				},
			),
			{ numRuns: 200 },
		);
	});

	it("computeDiffs is deterministic — same input, same output", () => {
		fc.assert(
			fc.property(
				fc.array(
					fc.tuple(fc.jsonValue(), resultArb, resultArb).map(([input, base, head]) =>
						entry(input, "fn", base, head),
					),
					{ minLength: 0, maxLength: 10 },
				),
				(entries) => {
					const diffs1 = computeDiffs(entries);
					const diffs2 = computeDiffs(entries);
					expect(diffs1).toEqual(diffs2);
				},
			),
			{ numRuns: 100 },
		);
	});
});
