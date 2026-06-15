import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { clusterAndMinimize, inputComplexity } from "./cluster.js";
import type { BehavioralDiff, DiffKind } from "../diff/types.js";
import type { ExecutionRecordResult } from "../flake/types.js";
import type { BehavioralCluster } from "./types.js";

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

function diff(
	input: unknown,
	functionName: string,
	diffKind: DiffKind,
	baseResult: ExecutionRecordResult,
	headResult: ExecutionRecordResult,
): BehavioralDiff {
	return { input, functionName, diffKind, baseResult, headResult };
}

// --- inputComplexity tests ---

describe("inputComplexity", () => {
	it("null and undefined are simplest", () => {
		expect(inputComplexity(null)).toBe(0);
		expect(inputComplexity(undefined)).toBe(0);
	});

	it("boolean is minimal", () => {
		expect(inputComplexity(true)).toBe(1);
		expect(inputComplexity(false)).toBe(1);
	});

	it("numbers scale with magnitude", () => {
		expect(inputComplexity(0)).toBe(1);
		expect(inputComplexity(5)).toBe(6);
		expect(inputComplexity(-3)).toBe(4);
	});

	it("strings scale with length", () => {
		expect(inputComplexity("")).toBe(1);
		expect(inputComplexity("abc")).toBe(4);
		expect(inputComplexity("hello world")).toBe(12);
	});

	it("arrays combine element complexities", () => {
		expect(inputComplexity([])).toBe(0);
		expect(inputComplexity([1])).toBe(3); // length(1) + complexity(1)=2
		expect(inputComplexity([1, 2])).toBe(7); // length(2) + 2 + 3
	});

	it("objects combine value complexities", () => {
		expect(inputComplexity({})).toBe(0);
		expect(inputComplexity({ a: 1 })).toBe(3); // keys(1) + complexity(1)=2
	});

	it("simpler inputs always have lower or equal complexity", () => {
		// null < boolean < small number < string < array < nested object
		expect(inputComplexity(null)).toBeLessThan(inputComplexity(true));
		expect(inputComplexity(true)).toBeLessThan(inputComplexity(5));
		expect(inputComplexity(1)).toBeLessThan(inputComplexity("hello"));
		expect(inputComplexity("a")).toBeLessThan(inputComplexity([1, 2, 3]));
	});
});

// --- clusterAndMinimize tests ---

describe("clusterAndMinimize", () => {
	it("empty input → empty output", () => {
		expect(clusterAndMinimize([])).toEqual([]);
	});

	it("single diff → single cluster", () => {
		const diffs: BehavioralDiff[] = [
			diff(5, "add", "value_changed", successResult(10), successResult(11)),
		];

		const clusters = clusterAndMinimize(diffs);
		expect(clusters).toHaveLength(1);
		expect(clusters[0]!.functionName).toBe("add");
		expect(clusters[0]!.diffKind).toBe("value_changed");
		expect(clusters[0]!.minimalInput).toBe(5);
		expect(clusters[0]!.inputCount).toBe(1);
		expect(clusters[0]!.allInputs).toEqual([5]);
	});

	it("two inputs causing same error type → one cluster", () => {
		const diffs: BehavioralDiff[] = [
			diff(
				"longstring",
				"validate",
				"started_throwing",
				successResult(true),
				errorResult("TypeError", "invalid input: longstring"),
			),
			diff(
				"x",
				"validate",
				"started_throwing",
				successResult(true),
				errorResult("TypeError", "invalid input: x"),
			),
		];

		const clusters = clusterAndMinimize(diffs);
		expect(clusters).toHaveLength(1);
		expect(clusters[0]!.inputCount).toBe(2);
		// "x" is simpler than "longstring"
		expect(clusters[0]!.minimalInput).toBe("x");
		expect(clusters[0]!.allInputs).toContain("x");
		expect(clusters[0]!.allInputs).toContain("longstring");
	});

	it("different behavioral changes → separate clusters", () => {
		const diffs: BehavioralDiff[] = [
			diff(1, "fn", "value_changed", successResult(10), successResult(20)),
			diff(2, "fn", "started_throwing", successResult(5), errorResult("Error", "fail")),
		];

		const clusters = clusterAndMinimize(diffs);
		expect(clusters).toHaveLength(2);
		const kinds = clusters.map((c) => c.diffKind).sort();
		expect(kinds).toEqual(["started_throwing", "value_changed"]);
	});

	it("different functions → separate clusters even with same diffKind", () => {
		const diffs: BehavioralDiff[] = [
			diff(1, "fn1", "value_changed", successResult(1), successResult(2)),
			diff(1, "fn2", "value_changed", successResult(1), successResult(2)),
		];

		const clusters = clusterAndMinimize(diffs);
		expect(clusters).toHaveLength(2);
	});

	it("minimization: finds simplest input that reproduces the diff", () => {
		const diffs: BehavioralDiff[] = [
			diff(
				{ items: [1, 2, 3, 4, 5] },
				"sum",
				"value_changed",
				successResult(15),
				successResult(16),
			),
			diff(
				{ items: [1] },
				"sum",
				"value_changed",
				successResult(1),
				successResult(2),
			),
			diff(
				{ items: [1, 2, 3] },
				"sum",
				"value_changed",
				successResult(6),
				successResult(7),
			),
		];

		const clusters = clusterAndMinimize(diffs);
		expect(clusters).toHaveLength(1);
		// {items: [1]} has complexity: 1(key) + 1(array length) + 2(num 1) = 4
		// {items: [1,2,3]} has more complexity
		// {items: [1,2,3,4,5]} has the most
		expect(clusters[0]!.minimalInput).toEqual({ items: [1] });
		expect(clusters[0]!.inputCount).toBe(3);
	});

	it("cluster IDs are unique", () => {
		const diffs: BehavioralDiff[] = [
			diff(1, "fn1", "value_changed", successResult(1), successResult(2)),
			diff(2, "fn2", "value_changed", successResult(3), successResult(4)),
			diff(3, "fn3", "started_throwing", successResult(1), errorResult("E", "m")),
		];

		const clusters = clusterAndMinimize(diffs);
		const ids = clusters.map((c) => c.id);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it("baseResult and headResult come from the minimal input's diff", () => {
		const diffs: BehavioralDiff[] = [
			diff("abc", "fn", "value_changed", successResult("ABC"), successResult("abc_head")),
			diff("x", "fn", "value_changed", successResult("X"), successResult("x_head")),
		];

		const clusters = clusterAndMinimize(diffs);
		expect(clusters).toHaveLength(1);
		// "x" is simpler, so its results should be the representative
		expect(clusters[0]!.minimalInput).toBe("x");
		expect(clusters[0]!.baseResult).toEqual(successResult("X"));
		expect(clusters[0]!.headResult).toEqual(successResult("x_head"));
	});

	it("error_changed with different target errors → separate clusters", () => {
		const diffs: BehavioralDiff[] = [
			diff(
				1,
				"fn",
				"error_changed",
				errorResult("TypeError", "a"),
				errorResult("RangeError", "b"),
			),
			diff(
				2,
				"fn",
				"error_changed",
				errorResult("TypeError", "c"),
				errorResult("SyntaxError", "d"),
			),
		];

		const clusters = clusterAndMinimize(diffs);
		// Different error transitions → different signatures
		expect(clusters).toHaveLength(2);
	});

	it("error_changed with same error type transition → same cluster", () => {
		const diffs: BehavioralDiff[] = [
			diff(
				1,
				"fn",
				"error_changed",
				errorResult("TypeError", "msg1"),
				errorResult("RangeError", "msg2"),
			),
			diff(
				2,
				"fn",
				"error_changed",
				errorResult("TypeError", "msg3"),
				errorResult("RangeError", "msg4"),
			),
		];

		const clusters = clusterAndMinimize(diffs);
		// Same error type transition → same signature → one cluster
		expect(clusters).toHaveLength(1);
		expect(clusters[0]!.inputCount).toBe(2);
	});

	it("timeout_changed clusters by direction", () => {
		const diffs: BehavioralDiff[] = [
			diff(1, "fn", "timeout_changed", successResult(1), timeoutResult()),
			diff(2, "fn", "timeout_changed", successResult(2), timeoutResult()),
			diff(3, "fn", "timeout_changed", timeoutResult(), successResult(3)),
		];

		const clusters = clusterAndMinimize(diffs);
		// Two directions: success→timeout and timeout→success
		expect(clusters).toHaveLength(2);
	});
});

// --- Property tests ---

describe("property tests", () => {
	const diffKindArb: fc.Arbitrary<DiffKind> = fc.constantFrom(
		"value_changed",
		"error_changed",
		"started_throwing",
		"stopped_throwing",
		"timeout_changed",
	);

	const resultArb: fc.Arbitrary<ExecutionRecordResult> = fc.oneof(
		fc.jsonValue().map((v) => successResult(v)),
		fc
			.record({
				type: fc.constantFrom("TypeError", "RangeError", "Error"),
				message: fc.string({ maxLength: 20 }),
			})
			.map((e) => errorResult(e.type, e.message)),
		fc.constant(timeoutResult()),
	);

	const behavioralDiffArb: fc.Arbitrary<BehavioralDiff> = fc
		.tuple(
			fc.jsonValue(),
			fc.constantFrom("fn1", "fn2", "fn3"),
			diffKindArb,
			resultArb,
			resultArb,
		)
		.map(([input, functionName, diffKind, baseResult, headResult]) =>
			diff(input, functionName, diffKind, baseResult, headResult),
		);

	it("shrinker always terminates — clusterAndMinimize returns in bounded time", () => {
		fc.assert(
			fc.property(
				fc.array(behavioralDiffArb, { minLength: 0, maxLength: 30 }),
				(diffs) => {
					// Just assert it completes without hanging
					const clusters = clusterAndMinimize(diffs);
					expect(clusters.length).toBeLessThanOrEqual(diffs.length);
					expect(clusters.length).toBeGreaterThanOrEqual(0);
				},
			),
			{ numRuns: 200 },
		);
	});

	it("total inputs across clusters equals input diff count", () => {
		fc.assert(
			fc.property(
				fc.array(behavioralDiffArb, { minLength: 0, maxLength: 20 }),
				(diffs) => {
					const clusters = clusterAndMinimize(diffs);
					const totalInputs = clusters.reduce((sum, c) => sum + c.inputCount, 0);
					expect(totalInputs).toBe(diffs.length);
				},
			),
			{ numRuns: 200 },
		);
	});

	it("every input appears in exactly one cluster", () => {
		fc.assert(
			fc.property(
				fc.array(behavioralDiffArb, { minLength: 1, maxLength: 15 }),
				(diffs) => {
					const clusters = clusterAndMinimize(diffs);
					const allInputsFlat = clusters.flatMap((c) => c.allInputs);
					expect(allInputsFlat.length).toBe(diffs.length);
				},
			),
			{ numRuns: 100 },
		);
	});

	it("minimalInput is always the least complex input in the cluster", () => {
		fc.assert(
			fc.property(
				fc.array(behavioralDiffArb, { minLength: 1, maxLength: 15 }),
				(diffs) => {
					const clusters = clusterAndMinimize(diffs);
					for (const cluster of clusters) {
						const minComplexity = inputComplexity(cluster.minimalInput);
						for (const input of cluster.allInputs) {
							expect(inputComplexity(input)).toBeGreaterThanOrEqual(minComplexity);
						}
					}
				},
			),
			{ numRuns: 100 },
		);
	});

	it("clustering is deterministic — same input, same output", () => {
		fc.assert(
			fc.property(
				fc.array(behavioralDiffArb, { minLength: 0, maxLength: 10 }),
				(diffs) => {
					const clusters1 = clusterAndMinimize(diffs);
					const clusters2 = clusterAndMinimize(diffs);
					expect(clusters1).toEqual(clusters2);
				},
			),
			{ numRuns: 100 },
		);
	});

	it("empty diffs → empty clusters", () => {
		const clusters = clusterAndMinimize([]);
		expect(clusters).toEqual([]);
	});
});
