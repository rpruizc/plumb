import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { computeChangeIdentity } from "./compute.js";
import type { ChangeIdentityInput } from "./types.js";

describe("computeChangeIdentity", () => {
	const baseInput: ChangeIdentityInput = {
		repoId: 42,
		functionName: "calculateTotal",
		filePath: "src/cart.ts",
		diffKind: "value_changed",
		baseResultSignature: '{"type":"value","value":100}',
		headResultSignature: '{"type":"value","value":99}',
	};

	it("same function + same behavioral sig → same identity", () => {
		const id1 = computeChangeIdentity(baseInput);
		const id2 = computeChangeIdentity({ ...baseInput });
		expect(id1).toBe(id2);
	});

	it("same function + different behavioral sig → different identity", () => {
		const id1 = computeChangeIdentity(baseInput);
		const id2 = computeChangeIdentity({
			...baseInput,
			headResultSignature: '{"type":"value","value":50}',
		});
		expect(id1).not.toBe(id2);
	});

	it("different function + same sig → different identity", () => {
		const id1 = computeChangeIdentity(baseInput);
		const id2 = computeChangeIdentity({
			...baseInput,
			functionName: "applyDiscount",
		});
		expect(id1).not.toBe(id2);
	});

	it("different file path + same function name → different identity", () => {
		const id1 = computeChangeIdentity(baseInput);
		const id2 = computeChangeIdentity({
			...baseInput,
			filePath: "src/checkout.ts",
		});
		expect(id1).not.toBe(id2);
	});

	it("different repo + same everything else → different identity", () => {
		const id1 = computeChangeIdentity(baseInput);
		const id2 = computeChangeIdentity({
			...baseInput,
			repoId: 99,
		});
		expect(id1).not.toBe(id2);
	});

	it("does not include run-specific data (stable across PRs/seeds/runs)", () => {
		// The identity is the same regardless of which PR or run triggers it
		// since those fields are not part of the input
		const id1 = computeChangeIdentity(baseInput);

		// Same computation with identical inputs always yields same result
		// (no hidden state from run/PR/seed/timestamp)
		const id2 = computeChangeIdentity({
			repoId: 42,
			functionName: "calculateTotal",
			filePath: "src/cart.ts",
			diffKind: "value_changed",
			baseResultSignature: '{"type":"value","value":100}',
			headResultSignature: '{"type":"value","value":99}',
		});
		expect(id1).toBe(id2);
	});

	it("produces a 64-char hex string (SHA-256)", () => {
		const id = computeChangeIdentity(baseInput);
		expect(id).toMatch(/^[a-f0-9]{64}$/);
	});

	it("normalizes path separators (Windows vs Unix)", () => {
		const id1 = computeChangeIdentity({
			...baseInput,
			filePath: "src/cart.ts",
		});
		const id2 = computeChangeIdentity({
			...baseInput,
			filePath: "src\\cart.ts",
		});
		expect(id1).toBe(id2);
	});

	it("normalizes leading ./ in file path", () => {
		const id1 = computeChangeIdentity({
			...baseInput,
			filePath: "src/cart.ts",
		});
		const id2 = computeChangeIdentity({
			...baseInput,
			filePath: "./src/cart.ts",
		});
		expect(id1).toBe(id2);
	});

	it("normalizes case in behavioral signatures and diffKind", () => {
		const id1 = computeChangeIdentity({
			...baseInput,
			diffKind: "VALUE_CHANGED",
			baseResultSignature: "SomeSignature",
			headResultSignature: "OtherSignature",
		});
		const id2 = computeChangeIdentity({
			...baseInput,
			diffKind: "value_changed",
			baseResultSignature: "somesignature",
			headResultSignature: "othersignature",
		});
		expect(id1).toBe(id2);
	});

	describe("property tests: stability", () => {
		const arbitraryInput = fc.record({
			repoId: fc.nat({ max: 10000 }),
			functionName: fc.string({ minLength: 1, maxLength: 50 }),
			filePath: fc.string({ minLength: 1, maxLength: 100 }),
			diffKind: fc.constantFrom(
				"value_changed",
				"error_changed",
				"started_throwing",
				"stopped_throwing",
				"timeout_changed",
			),
			baseResultSignature: fc.string({ minLength: 1, maxLength: 200 }),
			headResultSignature: fc.string({ minLength: 1, maxLength: 200 }),
		});

		it("is deterministic: same input always produces same output", () => {
			fc.assert(
				fc.property(arbitraryInput, (input) => {
					const id1 = computeChangeIdentity(input);
					const id2 = computeChangeIdentity(input);
					return id1 === id2;
				}),
				{ numRuns: 200 },
			);
		});

		it("is collision-resistant: different inputs produce different outputs", () => {
			fc.assert(
				fc.property(arbitraryInput, arbitraryInput, (a, b) => {
					// Skip if inputs happen to be identical after normalization
					const normA = JSON.stringify(a);
					const normB = JSON.stringify(b);
					if (normA === normB) return true;

					const idA = computeChangeIdentity(a);
					const idB = computeChangeIdentity(b);

					// With SHA-256, collisions are astronomically unlikely.
					// But we cannot guarantee no collision for all arbitrary inputs.
					// We only assert that at least some different inputs produce different hashes.
					// This is a weak test — just smoke checking hash distribution.
					return idA !== idB || normA === normB;
				}),
				{ numRuns: 200 },
			);
		});

		it("always produces 64-char hex", () => {
			fc.assert(
				fc.property(arbitraryInput, (input) => {
					const id = computeChangeIdentity(input);
					return /^[a-f0-9]{64}$/.test(id);
				}),
				{ numRuns: 200 },
			);
		});
	});
});
