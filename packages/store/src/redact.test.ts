import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { redactInput } from "./redact.js";

describe("redactInput", () => {
	it("passes through null and undefined", () => {
		expect(redactInput(null)).toBeNull();
		expect(redactInput(undefined)).toBeUndefined();
	});

	it("passes through numbers and booleans", () => {
		expect(redactInput(42)).toBe(42);
		expect(redactInput(true)).toBe(true);
		expect(redactInput(false)).toBe(false);
	});

	it("passes through short strings (<=100 chars)", () => {
		const short = "a".repeat(100);
		expect(redactInput(short)).toBe(short);
	});

	it("hashes long strings (>100 chars)", () => {
		const long = "b".repeat(101);
		const expectedHash = createHash("sha256").update(long).digest("hex");
		expect(redactInput(long)).toBe(`redacted:sha256:${expectedHash}`);
	});

	it("boundary: exactly 100 chars is NOT hashed", () => {
		const exactly100 = "x".repeat(100);
		expect(redactInput(exactly100)).toBe(exactly100);
	});

	it("boundary: 101 chars IS hashed", () => {
		const chars101 = "y".repeat(101);
		const result = redactInput(chars101);
		expect(result).toMatch(/^redacted:sha256:[a-f0-9]{64}$/);
	});

	it("recursively processes arrays", () => {
		const input = ["short", "a".repeat(150), 42];
		const result = redactInput(input) as unknown[];
		expect(result[0]).toBe("short");
		expect(result[1]).toMatch(/^redacted:sha256:/);
		expect(result[2]).toBe(42);
	});

	it("recursively processes objects", () => {
		const long = "c".repeat(200);
		const input = {
			name: "Alice",
			bio: long,
			nested: {
				description: long,
				count: 5,
			},
		};
		const result = redactInput(input) as Record<string, unknown>;
		expect(result.name).toBe("Alice");
		expect(result.bio).toMatch(/^redacted:sha256:/);

		const nested = result.nested as Record<string, unknown>;
		expect(nested.description).toMatch(/^redacted:sha256:/);
		expect(nested.count).toBe(5);
	});

	it("handles deeply nested structures", () => {
		const input = {
			level1: {
				level2: {
					level3: ["d".repeat(101)],
				},
			},
		};
		const result = redactInput(input) as Record<string, unknown>;
		const l1 = result.level1 as Record<string, unknown>;
		const l2 = l1.level2 as Record<string, unknown>;
		const l3 = l2.level3 as unknown[];
		expect(l3[0]).toMatch(/^redacted:sha256:/);
	});

	it("does not mutate the original input", () => {
		const long = "e".repeat(101);
		const input = { data: long };
		const original = { ...input };
		redactInput(input);
		expect(input.data).toBe(original.data);
	});
});
