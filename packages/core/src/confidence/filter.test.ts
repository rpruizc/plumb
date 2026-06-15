import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { ReportedChange } from "../report/types.js";
import { filterNoise } from "./filter.js";

// --- Helpers ---

function makeChange(overrides: Partial<ReportedChange> & { id: string }): ReportedChange {
	return {
		functionName: "testFn",
		summary: "A change was detected",
		diffKind: "value_changed",
		minimalInput: 42,
		baseResult: { status: "success", returnValue: 1 },
		headResult: { status: "success", returnValue: 2 },
		confidence: 0.8,
		inputCount: 5,
		...overrides,
	};
}

// --- Test 1: All changes above threshold, no labels → all surfaced ---

describe("filterNoise", () => {
	it("all changes above threshold with no labels → all surfaced", () => {
		const changes: ReportedChange[] = [
			makeChange({ id: "id-1", confidence: 0.9 }),
			makeChange({ id: "id-2", confidence: 0.7 }),
			makeChange({ id: "id-3", confidence: 0.5 }),
		];

		const result = filterNoise({
			changes,
			labels: new Map(),
		});

		expect(result.surfaced).toHaveLength(3);
		expect(result.suppressed).toHaveLength(0);
		expect(result.withheld).toHaveLength(0);
	});

	// --- Test 2: Some changes below threshold → withheld ---

	it("changes below threshold are withheld, not surfaced", () => {
		const changes: ReportedChange[] = [
			makeChange({ id: "id-1", confidence: 0.9 }),
			makeChange({ id: "id-2", confidence: 0.3 }),
			makeChange({ id: "id-3", confidence: 0.1 }),
		];

		const result = filterNoise({
			changes,
			labels: new Map(),
		});

		expect(result.surfaced).toHaveLength(1);
		expect(result.surfaced[0]?.id).toBe("id-1");
		expect(result.withheld).toHaveLength(2);
		expect(result.withheld.map((c) => c.id)).toEqual(["id-2", "id-3"]);
		expect(result.suppressed).toHaveLength(0);
	});

	// --- Test 3: All changes below threshold → nothing surfaced ---

	it("all changes below threshold → nothing surfaced, all withheld", () => {
		const changes: ReportedChange[] = [
			makeChange({ id: "id-1", confidence: 0.1 }),
			makeChange({ id: "id-2", confidence: 0.2 }),
			makeChange({ id: "id-3", confidence: 0.4 }),
		];

		const result = filterNoise({
			changes,
			labels: new Map(),
		});

		expect(result.surfaced).toHaveLength(0);
		expect(result.withheld).toHaveLength(3);
		expect(result.suppressed).toHaveLength(0);
	});

	// --- Test 4: Change with "intended" label → suppressed ---

	it("change with intended label is suppressed", () => {
		const changes: ReportedChange[] = [
			makeChange({ id: "id-1", confidence: 0.9 }),
			makeChange({ id: "id-2", confidence: 0.8 }),
		];

		const labels = new Map([["id-1", "intended"]]);

		const result = filterNoise({ changes, labels });

		expect(result.surfaced).toHaveLength(1);
		expect(result.surfaced[0]?.id).toBe("id-2");
		expect(result.suppressed).toHaveLength(1);
		expect(result.suppressed[0]?.id).toBe("id-1");
	});

	// --- Test 5: Change with "regression" label → still surfaced ---

	it("change with regression label is still surfaced (not suppressed)", () => {
		const changes: ReportedChange[] = [
			makeChange({ id: "id-1", confidence: 0.9 }),
			makeChange({ id: "id-2", confidence: 0.8 }),
		];

		const labels = new Map([["id-1", "regression"]]);

		const result = filterNoise({ changes, labels });

		expect(result.surfaced).toHaveLength(2);
		expect(result.suppressed).toHaveLength(0);
	});

	// --- Test 6: Same function, different change_identity → not over-suppressed ---

	it("same function, different change_identity → not over-suppressed", () => {
		const changes: ReportedChange[] = [
			makeChange({
				id: "fn-add-value_changed-sig1",
				functionName: "add",
				confidence: 0.9,
			}),
			makeChange({
				id: "fn-add-value_changed-sig2",
				functionName: "add",
				confidence: 0.85,
			}),
		];

		// Only the first identity is labeled intended
		const labels = new Map([["fn-add-value_changed-sig1", "intended"]]);

		const result = filterNoise({ changes, labels });

		// The second change in the same function still surfaces
		expect(result.surfaced).toHaveLength(1);
		expect(result.surfaced[0]?.id).toBe("fn-add-value_changed-sig2");
		expect(result.suppressed).toHaveLength(1);
		expect(result.suppressed[0]?.id).toBe("fn-add-value_changed-sig1");
	});

	// --- Test 7: Custom threshold (0.8) → only very high confidence surfaced ---

	it("custom threshold 0.8 → only very high confidence surfaced", () => {
		const changes: ReportedChange[] = [
			makeChange({ id: "id-1", confidence: 0.95 }),
			makeChange({ id: "id-2", confidence: 0.8 }),
			makeChange({ id: "id-3", confidence: 0.79 }),
			makeChange({ id: "id-4", confidence: 0.5 }),
		];

		const result = filterNoise({
			changes,
			labels: new Map(),
			confidenceThreshold: 0.8,
		});

		expect(result.surfaced).toHaveLength(2);
		expect(result.surfaced.map((c) => c.id)).toEqual(["id-1", "id-2"]);
		expect(result.withheld).toHaveLength(2);
		expect(result.withheld.map((c) => c.id)).toEqual(["id-3", "id-4"]);
	});

	// --- Test 8: Threshold 0 → everything surfaced (no gating) ---

	it("threshold 0 → everything surfaced (no gating)", () => {
		const changes: ReportedChange[] = [
			makeChange({ id: "id-1", confidence: 0.01 }),
			makeChange({ id: "id-2", confidence: 0 }),
			makeChange({ id: "id-3", confidence: 0.99 }),
		];

		const result = filterNoise({
			changes,
			labels: new Map(),
			confidenceThreshold: 0,
		});

		expect(result.surfaced).toHaveLength(3);
		expect(result.withheld).toHaveLength(0);
	});

	// --- Test 9: Metrics counts correct ---

	it("metrics counts are correct", () => {
		const changes: ReportedChange[] = [
			makeChange({ id: "id-1", confidence: 0.9 }),
			makeChange({ id: "id-2", confidence: 0.8 }),
			makeChange({ id: "id-3", confidence: 0.3 }),
			makeChange({ id: "id-4", confidence: 0.7 }),
			makeChange({ id: "id-5", confidence: 0.1 }),
		];

		const labels = new Map([["id-2", "intended"]]);

		const result = filterNoise({ changes, labels });

		expect(result.metrics.totalChanges).toBe(5);
		expect(result.metrics.surfacedCount).toBe(2); // id-1, id-4
		expect(result.metrics.suppressedCount).toBe(1); // id-2
		expect(result.metrics.withheldCount).toBe(2); // id-3, id-5
	});

	// --- Test 10: falsePositiveRate calculation correct ---

	it("falsePositiveRate is suppressed / total", () => {
		const changes: ReportedChange[] = [
			makeChange({ id: "id-1", confidence: 0.9 }),
			makeChange({ id: "id-2", confidence: 0.8 }),
			makeChange({ id: "id-3", confidence: 0.7 }),
			makeChange({ id: "id-4", confidence: 0.6 }),
		];

		const labels = new Map([
			["id-1", "intended"],
			["id-3", "intended"],
		]);

		const result = filterNoise({ changes, labels });

		// 2 suppressed out of 4 total = 0.5
		expect(result.metrics.falsePositiveRate).toBe(0.5);
	});

	it("falsePositiveRate is 0 when no changes", () => {
		const result = filterNoise({
			changes: [],
			labels: new Map(),
		});

		expect(result.metrics.falsePositiveRate).toBe(0);
		expect(result.metrics.totalChanges).toBe(0);
	});

	// --- Test 11: Combined: some suppressed + some withheld + some surfaced ---

	it("combined: suppressed + withheld + surfaced all present", () => {
		const changes: ReportedChange[] = [
			makeChange({ id: "high-intended", confidence: 0.9 }),
			makeChange({ id: "high-regression", confidence: 0.85 }),
			makeChange({ id: "high-unlabeled", confidence: 0.7 }),
			makeChange({ id: "low-1", confidence: 0.3 }),
			makeChange({ id: "low-2", confidence: 0.1 }),
		];

		const labels = new Map([
			["high-intended", "intended"],
			["high-regression", "regression"],
		]);

		const result = filterNoise({ changes, labels });

		expect(result.surfaced).toHaveLength(2);
		expect(result.surfaced.map((c) => c.id)).toEqual(["high-regression", "high-unlabeled"]);
		expect(result.suppressed).toHaveLength(1);
		expect(result.suppressed[0]?.id).toBe("high-intended");
		expect(result.withheld).toHaveLength(2);
		expect(result.withheld.map((c) => c.id)).toEqual(["low-1", "low-2"]);
		expect(result.metrics.totalChanges).toBe(5);
		expect(result.metrics.surfacedCount).toBe(2);
		expect(result.metrics.suppressedCount).toBe(1);
		expect(result.metrics.withheldCount).toBe(2);
		expect(result.metrics.falsePositiveRate).toBeCloseTo(1 / 5);
	});

	// --- Test 12: Property test — partition completeness ---

	it("property: surfaced + suppressed + withheld = total (partition completeness)", () => {
		const changeArb = fc
			.record({
				id: fc.string({ minLength: 1, maxLength: 20 }),
				confidence: fc.double({ min: 0, max: 1, noNaN: true }),
			})
			.map(({ id, confidence }) => makeChange({ id, confidence }));

		const labelArb = fc.oneof(fc.constant("intended"), fc.constant("regression"));

		fc.assert(
			fc.property(
				fc.array(changeArb, { minLength: 0, maxLength: 20 }),
				fc.double({ min: 0, max: 1, noNaN: true }),
				fc.array(fc.tuple(fc.string({ minLength: 1, maxLength: 20 }), labelArb), {
					minLength: 0,
					maxLength: 10,
				}),
				(changes, threshold, labelEntries) => {
					const labels = new Map(labelEntries);
					const result = filterNoise({ changes, labels, confidenceThreshold: threshold });

					// Partition completeness: all three buckets sum to total
					const partitionSize =
						result.surfaced.length + result.suppressed.length + result.withheld.length;
					expect(partitionSize).toBe(changes.length);

					// Metrics match
					expect(result.metrics.totalChanges).toBe(changes.length);
					expect(result.metrics.surfacedCount).toBe(result.surfaced.length);
					expect(result.metrics.suppressedCount).toBe(result.suppressed.length);
					expect(result.metrics.withheldCount).toBe(result.withheld.length);

					// False positive rate is valid
					if (changes.length > 0) {
						expect(result.metrics.falsePositiveRate).toBe(
							result.suppressed.length / changes.length,
						);
					} else {
						expect(result.metrics.falsePositiveRate).toBe(0);
					}
				},
			),
			{ numRuns: 200 },
		);
	});

	// Additional edge case: intended label on a below-threshold change → withheld, NOT suppressed

	it("intended label on below-threshold change → withheld (threshold takes priority)", () => {
		const changes: ReportedChange[] = [
			makeChange({ id: "low-intended", confidence: 0.2 }),
		];

		const labels = new Map([["low-intended", "intended"]]);

		const result = filterNoise({ changes, labels });

		// Below threshold = withheld, not suppressed (threshold is first gate)
		expect(result.withheld).toHaveLength(1);
		expect(result.suppressed).toHaveLength(0);
		expect(result.surfaced).toHaveLength(0);
	});

	// Edge: threshold exactly at boundary

	it("confidence exactly at threshold is surfaced (>= comparison)", () => {
		const changes: ReportedChange[] = [
			makeChange({ id: "id-1", confidence: 0.5 }),
		];

		const result = filterNoise({
			changes,
			labels: new Map(),
			confidenceThreshold: 0.5,
		});

		expect(result.surfaced).toHaveLength(1);
		expect(result.withheld).toHaveLength(0);
	});
});
