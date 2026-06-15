import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { classifyFile } from "./classify-file.js";
import { detectChanges } from "./detect-changes.js";
import { parseDiff } from "./parse-diff.js";
import { analyzeSource } from "./ts-analyzer.js";

// ─── Fixture diffs ───────────────────────────────────────────────────────────

const behaviorPreservingDiff = `diff --git a/src/cart.ts b/src/cart.ts
index abc1234..def5678 100644
--- a/src/cart.ts
+++ b/src/cart.ts
@@ -6,8 +6,12 @@ export interface Item {

 export function computeTotal(items: Item[]): number {
 	if (items.length === 0) {
 		throw new Error("EmptyCartError");
 	}
-	return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
+	return items.reduce((accumulator, currentItem) => accumulator + lineTotal(currentItem), 0);
+}
+
+function lineTotal(item: Item): number {
+	return item.price * item.quantity;
 }

 export function applyDiscount(total: number, discountPercent: number): number {
`;

const behaviorPreservingHead = `export interface Item {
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
	return \`$\${amount.toFixed(2)}\`;
}
`;

const plantedRegressionDiff = `diff --git a/src/cart.ts b/src/cart.ts
index abc1234..ghi9012 100644
--- a/src/cart.ts
+++ b/src/cart.ts
@@ -6,9 +6,6 @@ export interface Item {

 export function computeTotal(items: Item[]): number {
-	if (items.length === 0) {
-		throw new Error("EmptyCartError");
-	}
 	return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
 }

`;

const plantedRegressionHead = `export interface Item {
	name: string;
	price: number;
	quantity: number;
}

export function computeTotal(items: Item[]): number {
	return items.reduce((sum, item) => sum + item.price * item.quantity, 0);
}

export function applyDiscount(total: number, discountPercent: number): number {
	if (discountPercent < 0 || discountPercent > 100) {
		throw new Error("InvalidDiscountError");
	}
	return total * (1 - discountPercent / 100);
}

export function formatPrice(amount: number): string {
	return \`$\${amount.toFixed(2)}\`;
}
`;

const effectfulDiff = `diff --git a/src/db-user.ts b/src/db-user.ts
index ccc3333..ddd4444 100644
--- a/src/db-user.ts
+++ b/src/db-user.ts
@@ -8,7 +8,8 @@ export interface User {

 export async function fetchUser(id: string): Promise<User> {
-	const response = await fetch(\`https://api.example.com/users/\${id}\`);
+	const response = await fetch(\`https://api.example.com/v2/users/\${id}\`);
+	if (!response.ok) throw new Error("UserNotFound");
 	return response.json() as Promise<User>;
 }

`;

const effectfulHead = `import { readFileSync } from "node:fs";

export interface User {
	id: string;
	name: string;
	email: string;
}

export async function fetchUser(id: string): Promise<User> {
	const response = await fetch(\`https://api.example.com/v2/users/\${id}\`);
	if (!response.ok) throw new Error("UserNotFound");
	return response.json() as Promise<User>;
}

export function loadConfig(path: string): Record<string, unknown> {
	const raw = readFileSync(path, "utf-8");
	return JSON.parse(raw) as Record<string, unknown>;
}
`;

const nondeterministicDiff = `diff --git a/src/time-utils.ts b/src/time-utils.ts
index aaa1111..bbb2222 100644
--- a/src/time-utils.ts
+++ b/src/time-utils.ts
@@ -1,6 +1,6 @@
 export function getGreeting(): string {
 	const hour = new Date().getHours();
-	if (hour < 12) return "Good morning";
+	if (hour < 11) return "Good morning";
 	if (hour < 18) return "Good afternoon";
 	return "Good evening";
 }
`;

const nondeterministicHead = `export function getGreeting(): string {
	const hour = new Date().getHours();
	if (hour < 11) return "Good morning";
	if (hour < 18) return "Good afternoon";
	return "Good evening";
}

export function generateId(): string {
	return \`id-\${Math.random().toString(36).slice(2, 10)}\`;
}
`;

// ─── parseDiff tests ─────────────────────────────────────────────────────────

describe("parseDiff", () => {
	it("parses a simple diff with one file", () => {
		const result = parseDiff(plantedRegressionDiff);
		expect(result).toHaveLength(1);
		expect(result[0]!.filePath).toBe("src/cart.ts");
	});

	it("tracks changed lines correctly for additions", () => {
		const result = parseDiff(effectfulDiff);
		expect(result).toHaveLength(1);
		const file = result[0]!;
		expect(file.filePath).toBe("src/db-user.ts");
		// Lines 10 and 11 are the changed/added lines in the head
		expect(file.changedLines.has(10)).toBe(true);
		expect(file.changedLines.has(11)).toBe(true);
	});

	it("handles empty diff", () => {
		const result = parseDiff("");
		expect(result).toHaveLength(0);
	});

	it("handles diff with multiple files", () => {
		const multiFileDiff = `diff --git a/src/a.ts b/src/a.ts
index 111..222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,3 @@
 export function foo(): void {
-	console.log("old");
+	console.log("new");
 }
diff --git a/src/b.ts b/src/b.ts
index 333..444 100644
--- a/src/b.ts
+++ b/src/b.ts
@@ -1,3 +1,3 @@
 export function bar(): void {
-	return 1;
+	return 2;
 }
`;
		const result = parseDiff(multiFileDiff);
		expect(result).toHaveLength(2);
		expect(result[0]!.filePath).toBe("src/a.ts");
		expect(result[1]!.filePath).toBe("src/b.ts");
	});
});

// ─── classifyFile tests ──────────────────────────────────────────────────────

describe("classifyFile", () => {
	it("classifies .ts files as analyzable", () => {
		expect(classifyFile("src/cart.ts")).toEqual({ analyzable: true });
	});

	it("classifies .js files as analyzable", () => {
		expect(classifyFile("lib/utils.js")).toEqual({ analyzable: true });
	});

	it("classifies .md files as markdown", () => {
		expect(classifyFile("README.md")).toEqual({
			analyzable: false,
			reason: "markdown_file",
		});
	});

	it("classifies package.json as config", () => {
		expect(classifyFile("package.json")).toEqual({
			analyzable: false,
			reason: "config_file",
		});
	});

	it("classifies tsconfig.json as config", () => {
		expect(classifyFile("tsconfig.json")).toEqual({
			analyzable: false,
			reason: "config_file",
		});
	});

	it("classifies .d.ts files as generated", () => {
		expect(classifyFile("dist/index.d.ts")).toEqual({
			analyzable: false,
			reason: "generated_file",
		});
	});

	it("classifies .vue files as UI components", () => {
		expect(classifyFile("src/App.vue")).toEqual({
			analyzable: false,
			reason: "ui_component",
		});
	});

	it("classifies .css files as non-ts/js", () => {
		expect(classifyFile("styles/main.css")).toEqual({
			analyzable: false,
			reason: "non_ts_js_file",
		});
	});

	it("classifies vitest.config.ts as config", () => {
		expect(classifyFile("vitest.config.ts")).toEqual({
			analyzable: false,
			reason: "config_file",
		});
	});
});

// ─── analyzeSource tests ─────────────────────────────────────────────────────

describe("analyzeSource", () => {
	it("finds exported functions", () => {
		const source = `export function hello(name: string): string {
	return \`Hello, \${name}\`;
}`;
		const { exports, hasSyntaxError } = analyzeSource(source, "test.ts");
		expect(hasSyntaxError).toBe(false);
		expect(exports).toHaveLength(1);
		expect(exports[0]!.name).toBe("hello");
		expect(exports[0]!.kind).toBe("function");
		expect(exports[0]!.exportType).toBe("named");
		expect(exports[0]!.signature).toContain("hello");
		expect(exports[0]!.signature).toContain("name: string");
		expect(exports[0]!.signature).toContain(": string");
	});

	it("finds exported async functions", () => {
		const source = `export async function fetchData(url: string): Promise<string> {
	return "";
}`;
		const { exports } = analyzeSource(source, "test.ts");
		expect(exports).toHaveLength(1);
		expect(exports[0]!.signature).toContain("async");
		expect(exports[0]!.signature).toContain("Promise<string>");
	});

	it("finds exported class methods", () => {
		const source = `export class Calculator {
	add(a: number, b: number): number {
		return a + b;
	}
	subtract(a: number, b: number): number {
		return a - b;
	}
}`;
		const { exports } = analyzeSource(source, "test.ts");
		expect(exports).toHaveLength(2);
		expect(exports[0]!.name).toBe("Calculator.add");
		expect(exports[0]!.kind).toBe("method");
		expect(exports[1]!.name).toBe("Calculator.subtract");
	});

	it("finds exported arrow functions", () => {
		const source = `export const greet = (name: string): string => {
	return \`Hello, \${name}\`;
};`;
		const { exports } = analyzeSource(source, "test.ts");
		expect(exports).toHaveLength(1);
		expect(exports[0]!.name).toBe("greet");
		expect(exports[0]!.kind).toBe("function");
		expect(exports[0]!.signature).toContain("greet");
	});

	it("ignores non-exported functions", () => {
		const source = `function privateHelper(): void {}
export function publicFn(): void {}`;
		const { exports } = analyzeSource(source, "test.ts");
		expect(exports).toHaveLength(1);
		expect(exports[0]!.name).toBe("publicFn");
	});

	it("handles generic functions", () => {
		const source = `export function identity<T>(value: T): T {
	return value;
}`;
		const { exports } = analyzeSource(source, "test.ts");
		expect(exports).toHaveLength(1);
		expect(exports[0]!.signature).toContain("<T>");
		expect(exports[0]!.signature).toContain("value: T");
	});

	it("handles overloaded functions (implementation signature)", () => {
		const source = `export function parse(input: string): number;
export function parse(input: number): string;
export function parse(input: string | number): string | number {
	return typeof input === "string" ? parseInt(input) : String(input);
}`;
		const { exports } = analyzeSource(source, "test.ts");
		// All three declarations are exported function declarations
		// The implementation counts as one, plus each overload signature
		expect(exports.length).toBeGreaterThanOrEqual(1);
		// At least the implementation should be found
		const impl = exports.find((e) => e.signature.includes("string | number"));
		expect(impl).toBeDefined();
	});

	it("handles syntax errors gracefully", () => {
		const source = `export function broken(: {
	this is not valid typescript
}`;
		const { exports, hasSyntaxError } = analyzeSource(source, "test.ts");
		expect(hasSyntaxError).toBe(true);
		// Should not crash
	});

	it("handles empty source code", () => {
		const { exports, hasSyntaxError } = analyzeSource("", "test.ts");
		expect(hasSyntaxError).toBe(false);
		expect(exports).toHaveLength(0);
	});
});

// ─── detectChanges integration tests ─────────────────────────────────────────

describe("detectChanges", () => {
	describe("fixture: behavior-preserving", () => {
		it("targets computeTotal (the refactored function)", () => {
			const result = detectChanges(behaviorPreservingDiff, {
				"src/cart.ts": behaviorPreservingHead,
			});
			expect(result.analyzable).toBe(true);
			expect(result.targets).toHaveLength(1);
			expect(result.targets[0]!.functionName).toBe("computeTotal");
			expect(result.targets[0]!.filePath).toBe("src/cart.ts");
			expect(result.targets[0]!.kind).toBe("function");
			expect(result.targets[0]!.exportType).toBe("named");
			expect(result.targets[0]!.signature).toContain("computeTotal");
			expect(result.targets[0]!.signature).toContain("items: Item[]");
		});
	});

	describe("fixture: planted-regression", () => {
		it("targets computeTotal (guard clause removed)", () => {
			const result = detectChanges(plantedRegressionDiff, {
				"src/cart.ts": plantedRegressionHead,
			});
			expect(result.analyzable).toBe(true);
			expect(result.targets).toHaveLength(1);
			expect(result.targets[0]!.functionName).toBe("computeTotal");
			expect(result.targets[0]!.filePath).toBe("src/cart.ts");
		});
	});

	describe("fixture: effectful", () => {
		it("targets fetchUser (API endpoint changed)", () => {
			const result = detectChanges(effectfulDiff, {
				"src/db-user.ts": effectfulHead,
			});
			expect(result.analyzable).toBe(true);
			expect(result.targets).toHaveLength(1);
			expect(result.targets[0]!.functionName).toBe("fetchUser");
			expect(result.targets[0]!.filePath).toBe("src/db-user.ts");
			expect(result.targets[0]!.signature).toContain("async");
		});
	});

	describe("fixture: nondeterministic", () => {
		it("targets getGreeting (threshold changed)", () => {
			const result = detectChanges(nondeterministicDiff, {
				"src/time-utils.ts": nondeterministicHead,
			});
			expect(result.analyzable).toBe(true);
			expect(result.targets).toHaveLength(1);
			expect(result.targets[0]!.functionName).toBe("getGreeting");
		});
	});

	describe("config-only changes", () => {
		it("produces zero targets for config-only diff", () => {
			const configDiff = `diff --git a/tsconfig.json b/tsconfig.json
index 111..222 100644
--- a/tsconfig.json
+++ b/tsconfig.json
@@ -1,3 +1,4 @@
 {
+	"strict": true,
 	"target": "ES2022"
 }
`;
			const result = detectChanges(configDiff, {});
			expect(result.analyzable).toBe(false);
			expect(result.targets).toHaveLength(0);
			expect(result.skipped).toHaveLength(1);
			expect(result.skipped[0]!.reason).toBe("config_file");
		});

		it("produces zero targets for markdown-only diff", () => {
			const mdDiff = `diff --git a/README.md b/README.md
index 111..222 100644
--- a/README.md
+++ b/README.md
@@ -1,3 +1,4 @@
 # Project
+Some new text
 Old text
`;
			const result = detectChanges(mdDiff, {});
			expect(result.analyzable).toBe(false);
			expect(result.targets).toHaveLength(0);
			expect(result.skipped[0]!.reason).toBe("markdown_file");
		});

		it("produces zero targets for package.json-only diff", () => {
			const pkgDiff = `diff --git a/package.json b/package.json
index 111..222 100644
--- a/package.json
+++ b/package.json
@@ -1,3 +1,4 @@
 {
+	"version": "1.0.1",
 	"name": "my-app"
 }
`;
			const result = detectChanges(pkgDiff, {});
			expect(result.analyzable).toBe(false);
			expect(result.targets).toHaveLength(0);
		});
	});

	describe("edge cases", () => {
		it("handles TS file with no exported functions changed", () => {
			// A diff that changes only comments inside a file with exports
			const commentDiff = `diff --git a/src/utils.ts b/src/utils.ts
index 111..222 100644
--- a/src/utils.ts
+++ b/src/utils.ts
@@ -1,3 +1,3 @@
-// old comment
+// new comment
 export function add(a: number, b: number): number {
 	return a + b;
`;
			const source = `// new comment
export function add(a: number, b: number): number {
	return a + b;
}`;
			const result = detectChanges(commentDiff, { "src/utils.ts": source });
			// The comment is at line 1, function starts at line 2
			// so the change does NOT overlap with the function body
			expect(result.skipped.some((s) => s.reason === "no_exported_functions_changed")).toBe(true);
		});

		it("handles missing source file gracefully", () => {
			const diff = `diff --git a/src/deleted.ts b/src/deleted.ts
index 111..222 100644
--- a/src/deleted.ts
+++ b/src/deleted.ts
@@ -1,3 +1,3 @@
-old
+new
 line
`;
			const result = detectChanges(diff, {});
			expect(result.analyzable).toBe(false);
			expect(result.skipped).toHaveLength(1);
		});

		it("handles file with syntax errors", () => {
			const diff = `diff --git a/src/broken.ts b/src/broken.ts
index 111..222 100644
--- a/src/broken.ts
+++ b/src/broken.ts
@@ -1,3 +1,3 @@
-export function old(: {
+export function broken(: {
 	invalid syntax
 }
`;
			const brokenSource = `export function broken(: {
	invalid syntax
}`;
			const result = detectChanges(diff, { "src/broken.ts": brokenSource });
			// Should not crash, should skip gracefully
			expect(result.targets.length + result.skipped.length).toBeGreaterThan(0);
		});

		it("handles new file (all exports are targets)", () => {
			const newFileDiff = `diff --git a/src/new-module.ts b/src/new-module.ts
new file mode 100644
index 0000000..abc1234
--- /dev/null
+++ b/src/new-module.ts
@@ -0,0 +1,7 @@
+export function alpha(): void {}
+
+export function beta(x: number): number {
+	return x * 2;
+}
+
+function internal(): void {}
`;
			const source = `export function alpha(): void {}

export function beta(x: number): number {
	return x * 2;
}

function internal(): void {}
`;
			const result = detectChanges(newFileDiff, {
				"src/new-module.ts": source,
			});
			expect(result.analyzable).toBe(true);
			expect(result.targets).toHaveLength(2);
			expect(result.targets[0]!.functionName).toBe("alpha");
			expect(result.targets[1]!.functionName).toBe("beta");
		});

		it("handles mixed diff (some analyzable, some not)", () => {
			const mixedDiff = `diff --git a/README.md b/README.md
index 111..222 100644
--- a/README.md
+++ b/README.md
@@ -1 +1 @@
-# Old
+# New
diff --git a/src/math.ts b/src/math.ts
index 333..444 100644
--- a/src/math.ts
+++ b/src/math.ts
@@ -1,3 +1,3 @@
 export function multiply(a: number, b: number): number {
-	return a * b;
+	return a * b; // optimized
 }
`;
			const source = `export function multiply(a: number, b: number): number {
	return a * b; // optimized
}`;
			const result = detectChanges(mixedDiff, { "src/math.ts": source });
			expect(result.targets).toHaveLength(1);
			expect(result.targets[0]!.functionName).toBe("multiply");
			expect(result.skipped.some((s) => s.reason === "markdown_file")).toBe(true);
		});
	});

	describe("deterministic ordering", () => {
		it("sorts targets by file path then function name", () => {
			const diff = `diff --git a/src/z-module.ts b/src/z-module.ts
new file mode 100644
index 000..111
--- /dev/null
+++ b/src/z-module.ts
@@ -0,0 +1,3 @@
+export function zeta(): void {}
+export function alpha(): void {}
+export function middle(): void {}
diff --git a/src/a-module.ts b/src/a-module.ts
new file mode 100644
index 000..222
--- /dev/null
+++ b/src/a-module.ts
@@ -0,0 +1,2 @@
+export function beta(): void {}
+export function alpha(): void {}
`;
			const result = detectChanges(diff, {
				"src/z-module.ts": `export function zeta(): void {}
export function alpha(): void {}
export function middle(): void {}`,
				"src/a-module.ts": `export function beta(): void {}
export function alpha(): void {}`,
			});

			expect(result.targets).toHaveLength(5);
			// a-module comes before z-module
			expect(result.targets[0]!.filePath).toBe("src/a-module.ts");
			expect(result.targets[0]!.functionName).toBe("alpha");
			expect(result.targets[1]!.filePath).toBe("src/a-module.ts");
			expect(result.targets[1]!.functionName).toBe("beta");
			expect(result.targets[2]!.filePath).toBe("src/z-module.ts");
			expect(result.targets[2]!.functionName).toBe("alpha");
			expect(result.targets[3]!.filePath).toBe("src/z-module.ts");
			expect(result.targets[3]!.functionName).toBe("middle");
			expect(result.targets[4]!.filePath).toBe("src/z-module.ts");
			expect(result.targets[4]!.functionName).toBe("zeta");
		});
	});
});

// ─── Property tests ──────────────────────────────────────────────────────────

describe("property tests", () => {
	it("detectChanges always produces deterministic output (same input → same output)", () => {
		// Generate random but valid diff+source combos
		const fnNameArb = fc.stringMatching(/^[a-z][a-zA-Z0-9]{0,15}$/);
		const filePathArb = fc.stringMatching(/^src\/[a-z]{1,8}\.ts$/);

		fc.assert(
			fc.property(
				fc.array(fc.tuple(filePathArb, fnNameArb), { minLength: 1, maxLength: 5 }),
				(entries) => {
					// Build a synthetic diff and source for each entry
					let diffText = "";
					const headSources: Record<string, string> = {};

					for (const [filePath, fnName] of entries) {
						diffText += `diff --git a/${filePath} b/${filePath}
new file mode 100644
index 000..111
--- /dev/null
+++ b/${filePath}
@@ -0,0 +1,3 @@
+export function ${fnName}(): void {
+	// body
+}
`;
						headSources[filePath] = `export function ${fnName}(): void {\n\t// body\n}\n`;
					}

					const result1 = detectChanges(diffText, headSources);
					const result2 = detectChanges(diffText, headSources);

					// Same input must produce identical output
					expect(result1).toEqual(result2);
				},
			),
			{ numRuns: 50 },
		);
	});

	it("target list is always sorted by filePath then functionName", () => {
		const fnNameArb = fc.stringMatching(/^[a-z][a-zA-Z0-9]{0,10}$/);
		const filePathArb = fc.stringMatching(/^src\/[a-z]{1,6}\.ts$/);

		fc.assert(
			fc.property(
				fc.array(fc.tuple(filePathArb, fnNameArb), { minLength: 1, maxLength: 8 }),
				(entries) => {
					let diffText = "";
					const headSources: Record<string, string> = {};

					for (const [filePath, fnName] of entries) {
						diffText += `diff --git a/${filePath} b/${filePath}
new file mode 100644
index 000..111
--- /dev/null
+++ b/${filePath}
@@ -0,0 +1,3 @@
+export function ${fnName}(): void {
+	// body
+}
`;
						// If same file appears multiple times, last wins (which is fine)
						headSources[filePath] = `export function ${fnName}(): void {\n\t// body\n}\n`;
					}

					const result = detectChanges(diffText, headSources);

					// Verify sorted order
					for (let i = 1; i < result.targets.length; i++) {
						const prev = result.targets[i - 1]!;
						const curr = result.targets[i]!;
						const cmp = prev.filePath.localeCompare(curr.filePath);
						if (cmp === 0) {
							expect(prev.functionName.localeCompare(curr.functionName)).toBeLessThanOrEqual(0);
						} else {
							expect(cmp).toBeLessThan(0);
						}
					}
				},
			),
			{ numRuns: 100 },
		);
	});

	it("non-ts/js files never produce targets", () => {
		const nonTsExtensions = fc.constantFrom(
			".md",
			".json",
			".yaml",
			".css",
			".html",
			".png",
			".svg",
		);
		const fileNameArb = fc.stringMatching(/^[a-z]{1,8}$/);

		fc.assert(
			fc.property(fileNameArb, nonTsExtensions, (name, ext) => {
				const filePath = `src/${name}${ext}`;
				const diff = `diff --git a/${filePath} b/${filePath}
index 111..222 100644
--- a/${filePath}
+++ b/${filePath}
@@ -1 +1 @@
-old
+new
`;
				const result = detectChanges(diff, {});
				expect(result.targets).toHaveLength(0);
			}),
			{ numRuns: 50 },
		);
	});
});
