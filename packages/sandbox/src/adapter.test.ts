import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { SandboxAdapter } from "./adapter.js";

describe("SandboxAdapter", () => {
	const adapter = new SandboxAdapter();

	describe("execute (single function)", () => {
		it("executes a simple pure function and captures correct return value", async () => {
			const results = await adapter.execute({
				functionCode: `function add(a, b) { return a + b; }`,
				functionName: "add",
				inputs: [
					[2, 3],
					[10, 20],
					[0, 0],
				],
				timeoutMs: 5000,
			});

			expect(results).toHaveLength(3);
			expect(results[0]!.status).toBe("success");
			expect(results[0]!.returnValue).toBe(5);
			expect(results[0]!.durationMs).toBeGreaterThanOrEqual(0);

			expect(results[1]!.status).toBe("success");
			expect(results[1]!.returnValue).toBe(30);

			expect(results[2]!.status).toBe("success");
			expect(results[2]!.returnValue).toBe(0);
		});

		it("executes a function that throws and captures error type and message", async () => {
			const results = await adapter.execute({
				functionCode: `function explode(x) {
					if (x < 0) throw new RangeError("Value must be non-negative");
					return x;
				}`,
				functionName: "explode",
				inputs: [[-1]],
				timeoutMs: 5000,
			});

			expect(results).toHaveLength(1);
			expect(results[0]!.status).toBe("error");
			expect(results[0]!.error).toEqual({
				type: "RangeError",
				message: "Value must be non-negative",
			});
			expect(results[0]!.durationMs).toBeGreaterThanOrEqual(0);
		});

		it("kills infinite loop by timeout and returns timeout status", async () => {
			const results = await adapter.execute({
				functionCode: `function hang() { while(true) {} }`,
				functionName: "hang",
				inputs: [[]],
				timeoutMs: 500,
			});

			expect(results).toHaveLength(1);
			expect(results[0]!.status).toBe("timeout");
			expect(results[0]!.durationMs).toBe(500);
		}, 10000);

		it("executes same function with multiple inputs and returns results in order", async () => {
			const results = await adapter.execute({
				functionCode: `function square(n) { return n * n; }`,
				functionName: "square",
				inputs: [[1], [2], [3], [4], [5]],
				timeoutMs: 5000,
			});

			expect(results).toHaveLength(5);
			expect(results[0]!.returnValue).toBe(1);
			expect(results[1]!.returnValue).toBe(4);
			expect(results[2]!.returnValue).toBe(9);
			expect(results[3]!.returnValue).toBe(16);
			expect(results[4]!.returnValue).toBe(25);

			// Verify inputs are preserved in results
			expect(results[0]!.input).toEqual([1]);
			expect(results[4]!.input).toEqual([5]);
		});

		it("handles functions with non-array scalar inputs", async () => {
			const results = await adapter.execute({
				functionCode: `function identity(x) { return x; }`,
				functionName: "identity",
				inputs: [42, "hello", null, true],
				timeoutMs: 5000,
			});

			expect(results).toHaveLength(4);
			expect(results[0]!.returnValue).toBe(42);
			expect(results[1]!.returnValue).toBe("hello");
			expect(results[2]!.returnValue).toBeNull();
			expect(results[3]!.returnValue).toBe(true);
		});

		it("handles async functions", async () => {
			const results = await adapter.execute({
				functionCode: `async function delayed(x) { return x * 2; }`,
				functionName: "delayed",
				inputs: [[5]],
				timeoutMs: 5000,
			});

			expect(results).toHaveLength(1);
			expect(results[0]!.status).toBe("success");
			expect(results[0]!.returnValue).toBe(10);
		});

		it("executes exported TypeScript source after transpilation", async () => {
			const results = await adapter.execute({
				functionCode: `export interface Item {
					price: number;
					quantity: number;
				}

				export function computeTotal(items: Item[]): number {
					if (items.length === 0) {
						throw new Error("EmptyCartError");
					}
					return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
				}`,
				functionName: "computeTotal",
				inputs: [[[]], [[{ price: 5, quantity: 2 }]]],
				timeoutMs: 5000,
			});

			expect(results).toHaveLength(2);
			expect(results[0]!.status).toBe("error");
			expect(results[0]!.error?.message).toBe("EmptyCartError");
			expect(results[1]!.status).toBe("success");
			expect(results[1]!.returnValue).toBe(10);
		});
	});

	describe("executeDual (base vs head)", () => {
		it("executes base and head with different behavior and captures both correctly", async () => {
			const result = await adapter.executeDual({
				baseFunctionCode: `function calc(x) { return x * 2; }`,
				headFunctionCode: `function calc(x) { return x * 3; }`,
				functionName: "calc",
				inputs: [[5], [10]],
				timeoutMs: 5000,
			});

			expect(result.functionName).toBe("calc");

			expect(result.baseResults).toHaveLength(2);
			expect(result.baseResults[0]!.returnValue).toBe(10);
			expect(result.baseResults[1]!.returnValue).toBe(20);

			expect(result.headResults).toHaveLength(2);
			expect(result.headResults[0]!.returnValue).toBe(15);
			expect(result.headResults[1]!.returnValue).toBe(30);
		});

		it("captures when head introduces an error that base did not have", async () => {
			const result = await adapter.executeDual({
				baseFunctionCode: `function process(x) { return x + 1; }`,
				headFunctionCode: `function process(x) {
					if (x === 0) throw new Error("zero not allowed");
					return x + 1;
				}`,
				functionName: "process",
				inputs: [[0], [5]],
				timeoutMs: 5000,
			});

			// Base succeeds for both
			expect(result.baseResults[0]!.status).toBe("success");
			expect(result.baseResults[0]!.returnValue).toBe(1);
			expect(result.baseResults[1]!.status).toBe("success");
			expect(result.baseResults[1]!.returnValue).toBe(6);

			// Head throws for 0, succeeds for 5
			expect(result.headResults[0]!.status).toBe("error");
			expect(result.headResults[0]!.error!.message).toBe("zero not allowed");
			expect(result.headResults[1]!.status).toBe("success");
			expect(result.headResults[1]!.returnValue).toBe(6);
		});

		it("handles timeout in one version but not the other", async () => {
			const result = await adapter.executeDual({
				baseFunctionCode: `function slow(x) { return x; }`,
				headFunctionCode: `function slow(x) { while(true) {} }`,
				functionName: "slow",
				inputs: [[1]],
				timeoutMs: 500,
			});

			expect(result.baseResults[0]!.status).toBe("success");
			expect(result.baseResults[0]!.returnValue).toBe(1);

			expect(result.headResults[0]!.status).toBe("timeout");
		}, 10000);
	});

	describe("temp file cleanup", () => {
		it("cleans up temp files after execution", async () => {
			// Get the temp dir listing before
			const tmpBase = tmpdir();
			const dirsBefore = new Set(await readdir(tmpBase));

			await adapter.execute({
				functionCode: `function noop() { return null; }`,
				functionName: "noop",
				inputs: [[]],
				timeoutMs: 5000,
			});

			// Check that no new plumb-sandbox directories remain
			const dirsAfter = await readdir(tmpBase);
			const newDirs = dirsAfter.filter((d) => !dirsBefore.has(d) && d.startsWith("plumb-sandbox-"));
			expect(newDirs).toHaveLength(0);
		});

		it("cleans up temp files even when execution times out", async () => {
			const tmpBase = tmpdir();
			const dirsBefore = new Set(await readdir(tmpBase));

			await adapter.execute({
				functionCode: `function hang() { while(true) {} }`,
				functionName: "hang",
				inputs: [[]],
				timeoutMs: 300,
			});

			const dirsAfter = await readdir(tmpBase);
			const newDirs = dirsAfter.filter((d) => !dirsBefore.has(d) && d.startsWith("plumb-sandbox-"));
			expect(newDirs).toHaveLength(0);
		}, 10000);
	});

	describe("schema validation", () => {
		it("applies default timeout when not provided", async () => {
			// Should not hang (default timeout is 5000ms)
			const results = await adapter.execute({
				functionCode: `function ok() { return 1; }`,
				functionName: "ok",
				inputs: [[]],
			});

			expect(results[0]!.status).toBe("success");
		});

		it("applies default memory limit when not provided", async () => {
			const results = await adapter.execute({
				functionCode: `function ok() { return 1; }`,
				functionName: "ok",
				inputs: [[]],
			});

			expect(results[0]!.status).toBe("success");
		});
	});
});
