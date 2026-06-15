import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { classifyFunction, classifyTargets } from "./classifier.js";
import type { ClassificationInput } from "./types.js";

// --- Fixture source code (from fixtures/demo-repo/src/) ---

const SORT_SOURCE = `export function mergeSort(arr: number[]): number[] {
	if (arr.length <= 1) return arr;
	const mid = Math.floor(arr.length / 2);
	const left = mergeSort(arr.slice(0, mid));
	const right = mergeSort(arr.slice(mid));
	return merge(left, right);
}

function merge(left: number[], right: number[]): number[] {
	const result: number[] = [];
	let i = 0;
	let j = 0;
	while (i < left.length && j < right.length) {
		if (left[i]! <= right[j]!) {
			result.push(left[i]!);
			i++;
		} else {
			result.push(right[j]!);
			j++;
		}
	}
	return result.concat(left.slice(i)).concat(right.slice(j));
}
`;

const CART_SOURCE = `export interface Item {
	name: string;
	price: number;
	quantity: number;
}

export function computeTotal(items: Item[]): number {
	if (items.length === 0) {
		throw new Error("EmptyCartError");
	}
	return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}

export function applyDiscount(total: number, discountPercent: number): number {
	if (discountPercent < 0 || discountPercent > 100) {
		throw new Error("InvalidDiscountError");
	}
	return total * (1 - discountPercent / 100);
}

export function formatPrice(amount: number): string {
	return \`\$\${amount.toFixed(2)}\`;
}
`;

const DB_USER_SOURCE = `import { readFileSync } from "node:fs";

export interface User {
	id: string;
	name: string;
	email: string;
}

export async function fetchUser(id: string): Promise<User> {
	const response = await fetch(\`https://api.example.com/users/\${id}\`);
	return response.json() as Promise<User>;
}

export function loadConfig(path: string): Record<string, unknown> {
	const raw = readFileSync(path, "utf-8");
	return JSON.parse(raw) as Record<string, unknown>;
}
`;

const PG_DB_USER_SOURCE = `import { Pool } from "pg";

const pool = new Pool();

export async function getUser(id: number) {
\tconst result = await pool.query("SELECT * FROM users WHERE id = $1", [id]);
\treturn result.rows[0] ?? null;
}

export async function createUser(name: string, email: string) {
\tconst result = await pool.query(
\t\t"INSERT INTO users (name, email) VALUES ($1, $2) RETURNING *",
\t\t[name, email],
\t);
\treturn result.rows[0];
}

export async function deleteUser(id: number) {
\tawait pool.query("DELETE FROM users WHERE id = $1", [id]);
}
`;

const TIME_UTILS_SOURCE = `export function getGreeting(): string {
	const hour = new Date().getHours();
	if (hour < 12) return "Good morning";
	if (hour < 18) return "Good afternoon";
	return "Good evening";
}

export function generateId(): string {
	return \`id-\${Math.random().toString(36).slice(2, 10)}\`;
}
`;

// --- Tests ---

describe("purity classifier", () => {
	describe("pure functions", () => {
		it("classifies mergeSort as pure", () => {
			const input: ClassificationInput = {
				functionName: "mergeSort",
				filePath: "src/sort.ts",
				sourceCode: SORT_SOURCE,
			};

			const result = classifyFunction(input);

			expect(result.classification).toBe("pure");
			expect(result.functionName).toBe("mergeSort");
			expect(result.filePath).toBe("src/sort.ts");
			expect(result.reasons).toContain("no impure patterns detected");
		});

		it("classifies computeTotal as pure", () => {
			const input: ClassificationInput = {
				functionName: "computeTotal",
				filePath: "src/cart.ts",
				sourceCode: CART_SOURCE,
			};

			const result = classifyFunction(input);

			expect(result.classification).toBe("pure");
		});

		it("classifies applyDiscount as pure", () => {
			const input: ClassificationInput = {
				functionName: "applyDiscount",
				filePath: "src/cart.ts",
				sourceCode: CART_SOURCE,
			};

			const result = classifyFunction(input);

			expect(result.classification).toBe("pure");
		});

		it("classifies formatPrice as pure", () => {
			const input: ClassificationInput = {
				functionName: "formatPrice",
				filePath: "src/cart.ts",
				sourceCode: CART_SOURCE,
			};

			const result = classifyFunction(input);

			expect(result.classification).toBe("pure");
		});
	});

	describe("effectful functions", () => {
		it("classifies fetchUser as effectful (uses fetch)", () => {
			const input: ClassificationInput = {
				functionName: "fetchUser",
				filePath: "src/db-user.ts",
				sourceCode: DB_USER_SOURCE,
			};

			const result = classifyFunction(input);

			expect(result.classification).toBe("effectful");
			expect(result.reasons.some((r) => r.includes("fetch"))).toBe(true);
		});

		it("classifies loadConfig as effectful (uses readFileSync from node:fs)", () => {
			const input: ClassificationInput = {
				functionName: "loadConfig",
				filePath: "src/db-user.ts",
				sourceCode: DB_USER_SOURCE,
			};

			const result = classifyFunction(input);

			expect(result.classification).toBe("effectful");
			expect(result.reasons.some((r) => r.includes("readFileSync"))).toBe(true);
			expect(result.reasons.some((r) => r.includes("node:fs"))).toBe(true);
		});

		it("classifies function with process.env access as effectful", () => {
			const source = `export function getDbUrl(): string {
	return process.env.DATABASE_URL ?? "localhost";
}`;

			const result = classifyFunction({
				functionName: "getDbUrl",
				filePath: "src/config.ts",
				sourceCode: source,
			});

			expect(result.classification).toBe("effectful");
			expect(result.reasons.some((r) => r.includes("process.env"))).toBe(true);
		});

		it("classifies function with XMLHttpRequest as effectful", () => {
			const source = `export function sendData(url: string, data: string): void {
	const xhr = new XMLHttpRequest();
	xhr.open("POST", url);
	xhr.send(data);
}`;

			const result = classifyFunction({
				functionName: "sendData",
				filePath: "src/http.ts",
				sourceCode: source,
			});

			expect(result.classification).toBe("effectful");
			expect(result.reasons.some((r) => r.includes("XMLHttpRequest"))).toBe(true);
		});

		it("classifies function with process.exit as effectful", () => {
			const source = `export function shutdown(): void {
	process.exit(0);
}`;

			const result = classifyFunction({
				functionName: "shutdown",
				filePath: "src/util.ts",
				sourceCode: source,
			});

			expect(result.classification).toBe("effectful");
			expect(result.reasons.some((r) => r.includes("process.exit"))).toBe(true);
		});

		it("classifies function with http import as effectful", () => {
			const source = `import http from "node:http";

export function startServer(): void {
	const server = http.createServer();
	server.listen(3000);
}`;

			const result = classifyFunction({
				functionName: "startServer",
				filePath: "src/server.ts",
				sourceCode: source,
			});

			expect(result.classification).toBe("effectful");
			expect(result.reasons.some((r) => r.includes("node:http"))).toBe(true);
		});

		it("classifies pg Pool handles as effectful", () => {
			for (const functionName of ["getUser", "createUser", "deleteUser"]) {
				const result = classifyFunction({
					functionName,
					filePath: "src/db-user.ts",
					sourceCode: PG_DB_USER_SOURCE,
				});
				expect(result.classification).toBe("effectful");
			}
		});

		it("classifies function with child_process import as effectful", () => {
			const source = `import { execSync } from "child_process";

export function runCommand(cmd: string): string {
	return execSync(cmd, { encoding: "utf-8" });
}`;

			const result = classifyFunction({
				functionName: "runCommand",
				filePath: "src/shell.ts",
				sourceCode: source,
			});

			expect(result.classification).toBe("effectful");
			expect(result.reasons.some((r) => r.includes("execSync"))).toBe(true);
		});

		it("classifies function that mutates global state as effectful", () => {
			const source = `let counter = 0;

export function increment(): number {
	counter += 1;
	return counter;
}`;

			const result = classifyFunction({
				functionName: "increment",
				filePath: "src/counter.ts",
				sourceCode: source,
			});

			expect(result.classification).toBe("effectful");
			expect(
				result.reasons.some(
					(r) => r.includes("mutable outer-scope") || r.includes("mutates non-local"),
				),
			).toBe(true);
		});

		it("classifies function with closure over mutable state as effectful", () => {
			const source = `let state = { count: 0 };

export function getCount(): number {
	return state.count;
}`;

			const result = classifyFunction({
				functionName: "getCount",
				filePath: "src/state.ts",
				sourceCode: source,
			});

			expect(result.classification).toBe("effectful");
			expect(result.reasons.some((r) => r.includes("mutable outer-scope"))).toBe(true);
		});

		it("classifies function with console.log as effectful", () => {
			const source = `export function debug(msg: string): void {
	console.log(msg);
}`;

			const result = classifyFunction({
				functionName: "debug",
				filePath: "src/debug.ts",
				sourceCode: source,
			});

			expect(result.classification).toBe("effectful");
			expect(result.reasons.some((r) => r.includes("console.log"))).toBe(true);
		});
	});

	describe("nondeterministic functions", () => {
		it("classifies getGreeting as nondeterministic (uses new Date())", () => {
			const input: ClassificationInput = {
				functionName: "getGreeting",
				filePath: "src/time-utils.ts",
				sourceCode: TIME_UTILS_SOURCE,
			};

			const result = classifyFunction(input);

			expect(result.classification).toBe("nondeterministic");
			expect(result.reasons.some((r) => r.includes("new Date()"))).toBe(true);
		});

		it("classifies generateId as nondeterministic (uses Math.random())", () => {
			const input: ClassificationInput = {
				functionName: "generateId",
				filePath: "src/time-utils.ts",
				sourceCode: TIME_UTILS_SOURCE,
			};

			const result = classifyFunction(input);

			expect(result.classification).toBe("nondeterministic");
			expect(result.reasons.some((r) => r.includes("Math.random"))).toBe(true);
		});

		it("classifies function with Date.now() as nondeterministic", () => {
			const source = `export function getTimestamp(): number {
	return Date.now();
}`;

			const result = classifyFunction({
				functionName: "getTimestamp",
				filePath: "src/time.ts",
				sourceCode: source,
			});

			expect(result.classification).toBe("nondeterministic");
			expect(result.reasons.some((r) => r.includes("Date.now"))).toBe(true);
		});

		it("classifies function with performance.now() as nondeterministic", () => {
			const source = `export function measure(): number {
	return performance.now();
}`;

			const result = classifyFunction({
				functionName: "measure",
				filePath: "src/perf.ts",
				sourceCode: source,
			});

			expect(result.classification).toBe("nondeterministic");
			expect(result.reasons.some((r) => r.includes("performance.now"))).toBe(true);
		});
	});

	describe("conservative behavior", () => {
		it("classifies unknown function (not found in source) as effectful", () => {
			const result = classifyFunction({
				functionName: "nonexistentFunction",
				filePath: "src/foo.ts",
				sourceCode: "export function other(): void {}",
			});

			expect(result.classification).toBe("effectful");
			expect(result.reasons.some((r) => r.includes("not found"))).toBe(true);
		});

		it("effectful takes priority over nondeterministic", () => {
			const source = `import { writeFileSync } from "node:fs";

export function logTimestamp(): void {
	const now = new Date();
	writeFileSync("/tmp/log.txt", now.toISOString());
}`;

			const result = classifyFunction({
				functionName: "logTimestamp",
				filePath: "src/log.ts",
				sourceCode: source,
			});

			expect(result.classification).toBe("effectful");
		});
	});

	describe("transitive impurity", () => {
		it("function calling an effectful callee is classified effectful", () => {
			const source = `export function fetchUser(id: string): Promise<any> {
	return fetch(\`/api/users/\${id}\`);
}

export function getUser(id: string): Promise<any> {
	return fetchUser(id);
}`;

			const classifiedCallees = new Map([["fetchUser", "effectful" as const]]);

			const result = classifyFunction(
				{
					functionName: "getUser",
					filePath: "src/user.ts",
					sourceCode: source,
				},
				classifiedCallees,
			);

			expect(result.classification).toBe("effectful");
			expect(result.reasons.some((r) => r.includes("transitive impurity"))).toBe(true);
		});

		it("function calling a nondeterministic callee inherits nondeterministic", () => {
			const source = `export function generateId(): string {
	return Math.random().toString(36);
}

export function createItem(name: string): { id: string; name: string } {
	return { id: generateId(), name };
}`;

			const classifiedCallees = new Map([["generateId", "nondeterministic" as const]]);

			const result = classifyFunction(
				{
					functionName: "createItem",
					filePath: "src/items.ts",
					sourceCode: source,
				},
				classifiedCallees,
			);

			expect(result.classification).toBe("nondeterministic");
			expect(result.reasons.some((r) => r.includes("transitive"))).toBe(true);
		});

		it("function calling a pure callee remains pure", () => {
			const source = `export function add(a: number, b: number): number {
	return a + b;
}

export function sum(items: number[]): number {
	return items.reduce((acc, x) => add(acc, x), 0);
}`;

			const classifiedCallees = new Map([["add", "pure" as const]]);

			const result = classifyFunction(
				{
					functionName: "sum",
					filePath: "src/math.ts",
					sourceCode: source,
				},
				classifiedCallees,
			);

			expect(result.classification).toBe("pure");
		});
	});

	describe("classifyTargets (batch classification)", () => {
		it("classifies multiple targets from the same file", () => {
			const inputs: ClassificationInput[] = [
				{
					functionName: "computeTotal",
					filePath: "src/cart.ts",
					sourceCode: CART_SOURCE,
				},
				{
					functionName: "applyDiscount",
					filePath: "src/cart.ts",
					sourceCode: CART_SOURCE,
				},
				{
					functionName: "formatPrice",
					filePath: "src/cart.ts",
					sourceCode: CART_SOURCE,
				},
			];

			const result = classifyTargets(inputs);

			expect(result.targets).toHaveLength(3);
			expect(result.targets.every((t) => t.classification === "pure")).toBe(true);
			expect(result.analyzableCount).toBe(3);
			expect(result.skippedCount).toBe(0);
			expect(result.analyzableCoveragePercent).toBe(100);
		});

		it("reports analyzable coverage percent correctly", () => {
			const inputs: ClassificationInput[] = [
				{
					functionName: "mergeSort",
					filePath: "src/sort.ts",
					sourceCode: SORT_SOURCE,
				},
				{
					functionName: "fetchUser",
					filePath: "src/db-user.ts",
					sourceCode: DB_USER_SOURCE,
				},
				{
					functionName: "getGreeting",
					filePath: "src/time-utils.ts",
					sourceCode: TIME_UTILS_SOURCE,
				},
				{
					functionName: "loadConfig",
					filePath: "src/db-user.ts",
					sourceCode: DB_USER_SOURCE,
				},
			];

			const result = classifyTargets(inputs);

			// mergeSort = pure, fetchUser = effectful, getGreeting = nondeterministic, loadConfig = effectful
			expect(result.analyzableCount).toBe(2); // pure + nondeterministic
			expect(result.skippedCount).toBe(2); // effectful
			expect(result.analyzableCoveragePercent).toBe(50);
		});

		it("behavior-preserving fixture: computeTotal classified analyzable", () => {
			const behaviorPreservingSource = `export interface Item {
	name: string;
	price: number;
	quantity: number;
}

export function computeTotal(items: Item[]): number {
	if (items.length === 0) {
		throw new Error("EmptyCartError");
	}
	return items.reduce((accumulator, currentItem) => accumulator + lineTotal(currentItem), 0);
}

function lineTotal(item: Item): number {
	return item.price * item.quantity;
}

export function applyDiscount(total: number, discountPercent: number): number {
	if (discountPercent < 0 || discountPercent > 100) {
		throw new Error("InvalidDiscountError");
	}
	return total * (1 - discountPercent / 100);
}

export function formatPrice(amount: number): string {
	return \`\$\${amount.toFixed(2)}\`;
}
`;

			const result = classifyFunction({
				functionName: "computeTotal",
				filePath: "src/cart.ts",
				sourceCode: behaviorPreservingSource,
			});

			expect(result.classification).toBe("pure");
		});

		it("effectful fixture: fetchUser and loadConfig classified skip", () => {
			const effectfulResult1 = classifyFunction({
				functionName: "fetchUser",
				filePath: "src/db-user.ts",
				sourceCode: DB_USER_SOURCE,
			});

			const effectfulResult2 = classifyFunction({
				functionName: "loadConfig",
				filePath: "src/db-user.ts",
				sourceCode: DB_USER_SOURCE,
			});

			expect(effectfulResult1.classification).toBe("effectful");
			expect(effectfulResult2.classification).toBe("effectful");
		});

		it("nondeterministic fixture: getGreeting and generateId classified nondeterministic", () => {
			const result1 = classifyFunction({
				functionName: "getGreeting",
				filePath: "src/time-utils.ts",
				sourceCode: TIME_UTILS_SOURCE,
			});

			const result2 = classifyFunction({
				functionName: "generateId",
				filePath: "src/time-utils.ts",
				sourceCode: TIME_UTILS_SOURCE,
			});

			expect(result1.classification).toBe("nondeterministic");
			expect(result2.classification).toBe("nondeterministic");
		});

		it("empty inputs produces zero coverage", () => {
			const result = classifyTargets([]);

			expect(result.targets).toHaveLength(0);
			expect(result.analyzableCount).toBe(0);
			expect(result.skippedCount).toBe(0);
			expect(result.analyzableCoveragePercent).toBe(0);
		});
	});

	describe("edge cases", () => {
		it("arrow function exports are classified correctly", () => {
			const source = "export const double = (x: number): number => x * 2;";

			const result = classifyFunction({
				functionName: "double",
				filePath: "src/math.ts",
				sourceCode: source,
			});

			expect(result.classification).toBe("pure");
		});

		it("async function with only pure logic is still pure", () => {
			const source = `export async function compute(x: number): Promise<number> {
	return x * 2;
}`;

			const result = classifyFunction({
				functionName: "compute",
				filePath: "src/async.ts",
				sourceCode: source,
			});

			expect(result.classification).toBe("pure");
		});

		it("function with local let/var is not flagged for closure", () => {
			const source = `export function sumArray(arr: number[]): number {
	let total = 0;
	for (const item of arr) {
		total += item;
	}
	return total;
}`;

			const result = classifyFunction({
				functionName: "sumArray",
				filePath: "src/sum.ts",
				sourceCode: source,
			});

			expect(result.classification).toBe("pure");
		});

		it("WebSocket constructor is effectful", () => {
			const source = `export function connect(url: string): WebSocket {
	return new WebSocket(url);
}`;

			const result = classifyFunction({
				functionName: "connect",
				filePath: "src/ws.ts",
				sourceCode: source,
			});

			expect(result.classification).toBe("effectful");
			expect(result.reasons.some((r) => r.includes("WebSocket"))).toBe(true);
		});

		it("function using fs/promises is effectful", () => {
			const source = `import { readFile } from "fs/promises";

export async function read(path: string): Promise<string> {
	return readFile(path, "utf-8");
}`;

			const result = classifyFunction({
				functionName: "read",
				filePath: "src/io.ts",
				sourceCode: source,
			});

			expect(result.classification).toBe("effectful");
		});

		it("Math.floor is not nondeterministic", () => {
			const source = `export function half(x: number): number {
	return Math.floor(x / 2);
}`;

			const result = classifyFunction({
				functionName: "half",
				filePath: "src/math.ts",
				sourceCode: source,
			});

			expect(result.classification).toBe("pure");
		});

		it("const at file level does NOT trigger closure-over-mutable-state", () => {
			const source = `const CONFIG = { maxRetries: 3 };

export function getMaxRetries(): number {
	return CONFIG.maxRetries;
}`;

			const result = classifyFunction({
				functionName: "getMaxRetries",
				filePath: "src/config.ts",
				sourceCode: source,
			});

			expect(result.classification).toBe("pure");
		});

		it("var at file level triggers closure-over-mutable-state", () => {
			const source = `var counter = 0;

export function getCounter(): number {
	return counter;
}`;

			const result = classifyFunction({
				functionName: "getCounter",
				filePath: "src/counter.ts",
				sourceCode: source,
			});

			expect(result.classification).toBe("effectful");
			expect(result.reasons.some((r) => r.includes("mutable outer-scope"))).toBe(true);
		});

		it("namespace import from effectful module is detected", () => {
			const source = `import * as fs from "node:fs";

export function exists(path: string): boolean {
	return fs.existsSync(path);
}`;

			const result = classifyFunction({
				functionName: "exists",
				filePath: "src/fs-check.ts",
				sourceCode: source,
			});

			expect(result.classification).toBe("effectful");
		});
	});

	describe("property tests", () => {
		// Generate arbitrary pure function source code
		const pureFunctionArb = fc
			.tuple(
				fc.string({ minLength: 1, maxLength: 10, unit: fc.constantFrom(..."abcdefghij") }),
				fc.constantFrom("number", "string", "boolean"),
			)
			.map(([name, returnType]) => ({
				name: `fn_${name}`,
				source: `export function fn_${name}(x: ${returnType}): ${returnType} { return x; }`,
			}));

		it("a function calling a known-effectful callee is NEVER classified pure", () => {
			fc.assert(
				fc.property(
					fc.string({ minLength: 1, maxLength: 10, unit: fc.constantFrom(..."abcdefghij") }),
					(calleeName) => {
						const fnName = `caller_${calleeName}`;
						const source = `export function effectful_${calleeName}(): void {}
export function ${fnName}(): void {
	effectful_${calleeName}();
}`;

						const classifiedCallees = new Map([[`effectful_${calleeName}`, "effectful" as const]]);

						const result = classifyFunction(
							{
								functionName: fnName,
								filePath: "src/test.ts",
								sourceCode: source,
							},
							classifiedCallees,
						);

						expect(result.classification).not.toBe("pure");
						expect(result.classification).toBe("effectful");
					},
				),
				{ numRuns: 50 },
			);
		});

		it("pure identity functions are always classified pure", () => {
			fc.assert(
				fc.property(pureFunctionArb, ({ name, source }) => {
					const result = classifyFunction({
						functionName: name,
						filePath: "src/generated.ts",
						sourceCode: source,
					});

					expect(result.classification).toBe("pure");
				}),
				{ numRuns: 50 },
			);
		});

		it("classification is deterministic — same input always produces same output", () => {
			fc.assert(
				fc.property(
					fc.constantFrom(
						{ fn: "mergeSort", file: "src/sort.ts", src: SORT_SOURCE },
						{ fn: "computeTotal", file: "src/cart.ts", src: CART_SOURCE },
						{ fn: "fetchUser", file: "src/db-user.ts", src: DB_USER_SOURCE },
						{ fn: "getGreeting", file: "src/time-utils.ts", src: TIME_UTILS_SOURCE },
						{ fn: "generateId", file: "src/time-utils.ts", src: TIME_UTILS_SOURCE },
						{ fn: "loadConfig", file: "src/db-user.ts", src: DB_USER_SOURCE },
					),
					({ fn, file, src }) => {
						const input: ClassificationInput = {
							functionName: fn,
							filePath: file,
							sourceCode: src,
						};

						const result1 = classifyFunction(input);
						const result2 = classifyFunction(input);

						expect(result1.classification).toBe(result2.classification);
						expect(result1.reasons).toEqual(result2.reasons);
					},
				),
				{ numRuns: 30 },
			);
		});

		it("effectful > nondeterministic > pure priority is always maintained", () => {
			// A function with both effectful and nondeterministic traits → effectful
			const source = `import { writeFileSync } from "node:fs";

export function logRandom(): void {
	const val = Math.random();
	writeFileSync("/tmp/rand.txt", String(val));
}`;

			const result = classifyFunction({
				functionName: "logRandom",
				filePath: "src/mixed.ts",
				sourceCode: source,
			});

			expect(result.classification).toBe("effectful");
		});
	});

	describe("integration: full fixture verification", () => {
		it("demo-repo mergeSort → pure", () => {
			const result = classifyFunction({
				functionName: "mergeSort",
				filePath: "fixtures/demo-repo/src/sort.ts",
				sourceCode: SORT_SOURCE,
			});
			expect(result.classification).toBe("pure");
		});

		it("effectful fixture → classified skip and never executed downstream", () => {
			const inputs: ClassificationInput[] = [
				{
					functionName: "fetchUser",
					filePath: "fixtures/demo-repo/src/db-user.ts",
					sourceCode: DB_USER_SOURCE,
				},
				{
					functionName: "loadConfig",
					filePath: "fixtures/demo-repo/src/db-user.ts",
					sourceCode: DB_USER_SOURCE,
				},
			];

			const result = classifyTargets(inputs);

			// Both must be effectful
			for (const target of result.targets) {
				expect(target.classification).toBe("effectful");
			}
			expect(result.analyzableCount).toBe(0);
			expect(result.skippedCount).toBe(2);
			expect(result.analyzableCoveragePercent).toBe(0);
		});

		it("behavior-preserving fixture pure functions → analyzable", () => {
			const inputs: ClassificationInput[] = [
				{
					functionName: "computeTotal",
					filePath: "fixtures/prs/behavior-preserving/head/cart.ts",
					sourceCode: CART_SOURCE,
				},
				{
					functionName: "applyDiscount",
					filePath: "fixtures/prs/behavior-preserving/head/cart.ts",
					sourceCode: CART_SOURCE,
				},
				{
					functionName: "formatPrice",
					filePath: "fixtures/prs/behavior-preserving/head/cart.ts",
					sourceCode: CART_SOURCE,
				},
			];

			const result = classifyTargets(inputs);

			expect(result.targets.every((t) => t.classification === "pure")).toBe(true);
			expect(result.analyzableCoveragePercent).toBe(100);
		});

		it("nondeterministic fixture → classified nondeterministic", () => {
			const inputs: ClassificationInput[] = [
				{
					functionName: "getGreeting",
					filePath: "fixtures/prs/nondeterministic/head/time-utils.ts",
					sourceCode: TIME_UTILS_SOURCE,
				},
				{
					functionName: "generateId",
					filePath: "fixtures/prs/nondeterministic/head/time-utils.ts",
					sourceCode: TIME_UTILS_SOURCE,
				},
			];

			const result = classifyTargets(inputs);

			for (const target of result.targets) {
				expect(target.classification).toBe("nondeterministic");
			}
			// Nondeterministic IS analyzable (will be executed, results filtered by flake filter)
			expect(result.analyzableCount).toBe(2);
			expect(result.analyzableCoveragePercent).toBe(100);
		});

		it("mixed repo coverage calculation", () => {
			const inputs: ClassificationInput[] = [
				{ functionName: "mergeSort", filePath: "src/sort.ts", sourceCode: SORT_SOURCE },
				{ functionName: "computeTotal", filePath: "src/cart.ts", sourceCode: CART_SOURCE },
				{ functionName: "fetchUser", filePath: "src/db-user.ts", sourceCode: DB_USER_SOURCE },
				{ functionName: "loadConfig", filePath: "src/db-user.ts", sourceCode: DB_USER_SOURCE },
				{
					functionName: "getGreeting",
					filePath: "src/time-utils.ts",
					sourceCode: TIME_UTILS_SOURCE,
				},
				{
					functionName: "generateId",
					filePath: "src/time-utils.ts",
					sourceCode: TIME_UTILS_SOURCE,
				},
			];

			const result = classifyTargets(inputs);

			// 2 pure + 2 nondeterministic = 4 analyzable, 2 effectful = skipped
			expect(result.analyzableCount).toBe(4);
			expect(result.skippedCount).toBe(2);
			// 4/6 = 67%
			expect(result.analyzableCoveragePercent).toBe(67);
		});
	});
});
