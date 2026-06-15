/**
 * Purity / analyzability classifier — pure module.
 *
 * Uses TypeScript AST to statically analyze function bodies and classify them:
 *   - `pure` → safe to execute in sandbox, results are meaningful
 *   - `nondeterministic` → will be executed but results filtered by flake filter
 *   - `effectful` → skip entirely, never execute (DB/network/fs/process side effects)
 *
 * Conservative: unknown patterns → effectful (skip).
 * No IO — all source code is passed in as strings.
 */

import ts from "typescript";
import type {
	ClassificationInput,
	ClassificationResult,
	ClassifiedTarget,
	PurityClassification,
} from "./types.js";

// --- Known effectful imports (node built-ins with IO) ---

const EFFECTFUL_MODULES = new Set([
	"@prisma/client",
	"better-sqlite3",
	"fs",
	"node:fs",
	"fs/promises",
	"node:fs/promises",
	"ioredis",
	"mongodb",
	"mongoose",
	"mysql",
	"mysql2",
	"net",
	"node:net",
	"http",
	"node:http",
	"https",
	"node:https",
	"http2",
	"node:http2",
	"child_process",
	"node:child_process",
	"dgram",
	"node:dgram",
	"dns",
	"node:dns",
	"tls",
	"node:tls",
	"cluster",
	"node:cluster",
	"worker_threads",
	"node:worker_threads",
	"pg",
	"postgres",
	"redis",
	"sqlite3",
]);

// --- Known effectful global identifiers ---

const EFFECTFUL_GLOBALS = new Set(["fetch", "XMLHttpRequest", "WebSocket", "EventSource"]);

// --- Known effectful call patterns (object.method) ---

const EFFECTFUL_CALL_PATTERNS = new Set([
	"process.exit",
	"process.kill",
	"console.log",
	"console.error",
	"console.warn",
	"console.info",
	"console.debug",
]);

// --- Known nondeterministic patterns ---

const NONDETERMINISTIC_CALL_PATTERNS = new Set([
	"Date.now",
	"Math.random",
	"performance.now",
	"crypto.randomUUID",
	"crypto.getRandomValues",
]);

const NONDETERMINISTIC_NEW_EXPRESSIONS = new Set(["Date"]);

/**
 * Classify a single function target based on static AST analysis.
 *
 * @param input - The function to classify with its source code and callees
 * @param classifiedCallees - Already-classified callees for transitive analysis
 * @returns The classified target
 */
export function classifyFunction(
	input: ClassificationInput,
	classifiedCallees?: Map<string, PurityClassification>,
): ClassifiedTarget {
	const { functionName, filePath, sourceCode } = input;
	const reasons: string[] = [];
	let classification: PurityClassification = "pure";

	// Parse the source file
	const sourceFile = ts.createSourceFile(
		filePath,
		sourceCode,
		ts.ScriptTarget.ESNext,
		true,
		filePath.endsWith(".tsx") || filePath.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
	);

	// Collect file-level import information
	const importedIdentifiers = collectImportedIdentifiers(sourceFile);
	const effectfulImports = collectEffectfulBindings(sourceFile, importedIdentifiers);

	// Find the target function node
	const functionNode = findFunctionNode(sourceFile, functionName);

	if (!functionNode) {
		// Conservative: can't find the function → effectful
		reasons.push(`function "${functionName}" not found in source — conservative skip`);
		return { functionName, filePath, classification: "effectful", reasons };
	}

	// Check for effectful imports used in the function body
	const effectfulImportReasons = checkEffectfulImportUsage(
		functionNode,
		sourceFile,
		effectfulImports,
		importedIdentifiers,
	);
	if (effectfulImportReasons.length > 0) {
		classification = "effectful";
		reasons.push(...effectfulImportReasons);
	}

	// Check for effectful global calls (fetch, XMLHttpRequest, etc.)
	const effectfulGlobalReasons = checkEffectfulGlobals(functionNode, sourceFile);
	if (effectfulGlobalReasons.length > 0) {
		classification = "effectful";
		reasons.push(...effectfulGlobalReasons);
	}

	// Check for effectful call patterns (process.exit, etc.)
	const effectfulCallReasons = checkEffectfulCallPatterns(functionNode, sourceFile);
	if (effectfulCallReasons.length > 0) {
		classification = "effectful";
		reasons.push(...effectfulCallReasons);
	}

	// Check for process.env access
	const processEnvReasons = checkProcessEnvAccess(functionNode, sourceFile);
	if (processEnvReasons.length > 0) {
		classification = "effectful";
		reasons.push(...processEnvReasons);
	}

	// Check for global variable mutation
	const globalMutationReasons = checkGlobalMutation(functionNode, sourceFile);
	if (globalMutationReasons.length > 0) {
		classification = "effectful";
		reasons.push(...globalMutationReasons);
	}

	// Check for closure over mutable state (let/var in outer scope)
	const closureReasons = checkClosureOverMutableState(functionNode, sourceFile);
	if (closureReasons.length > 0 && classification !== "effectful") {
		classification = "effectful";
		reasons.push(...closureReasons);
	}

	// Only check nondeterministic patterns if not already effectful
	if (classification !== "effectful") {
		const nondeterministicReasons = checkNondeterministic(functionNode, sourceFile);
		if (nondeterministicReasons.length > 0) {
			classification = "nondeterministic";
			reasons.push(...nondeterministicReasons);
		}
	}

	// Transitive impurity: check if any callee is effectful
	if (classification !== "effectful" && classifiedCallees) {
		const transitiveReasons = checkTransitiveImpurity(functionNode, sourceFile, classifiedCallees);
		if (transitiveReasons.effectful.length > 0) {
			classification = "effectful";
			reasons.push(...transitiveReasons.effectful);
		} else if (
			classification !== "nondeterministic" &&
			transitiveReasons.nondeterministic.length > 0
		) {
			classification = "nondeterministic";
			reasons.push(...transitiveReasons.nondeterministic);
		}
	}

	if (reasons.length === 0) {
		reasons.push("no impure patterns detected");
	}

	return { functionName, filePath, classification, reasons };
}

/**
 * Classify multiple function targets, handling transitive impurity.
 * Processes targets in dependency order: first classify targets with no internal callees,
 * then use those results to classify targets that call other targets.
 */
export function classifyTargets(inputs: ClassificationInput[]): ClassificationResult {
	const classified = new Map<string, PurityClassification>();
	const results: ClassifiedTarget[] = [];

	// First pass: classify all targets independently (without transitive analysis)
	// Then do a second pass with transitive information
	// This handles simple cases; for full transitive we'd need a dependency graph.
	// For the MVP, we do two passes.

	// Pass 1: classify each function, building the callee map
	for (const input of inputs) {
		const result = classifyFunction(input, classified);
		results.push(result);
		classified.set(input.functionName, result.classification);
	}

	// Pass 2: re-classify any "pure" targets that might call effectful ones
	for (let i = 0; i < results.length; i++) {
		const input = inputs[i];
		if (!input) continue;
		const result = classifyFunction(input, classified);
		results[i] = result;
		classified.set(input.functionName, result.classification);
	}

	const analyzableCount = results.filter(
		(r) => r.classification === "pure" || r.classification === "nondeterministic",
	).length;
	const skippedCount = results.filter((r) => r.classification === "effectful").length;
	const total = results.length;

	return {
		targets: results,
		analyzableCount,
		skippedCount,
		analyzableCoveragePercent: total > 0 ? Math.round((analyzableCount / total) * 100) : 0,
	};
}

// --- Internal analysis helpers ---

/**
 * Collect all effectful module imports from the file.
 * Returns a set of local binding names that come from effectful modules.
 */
function collectEffectfulBindings(
	sourceFile: ts.SourceFile,
	importedIdentifiers: Map<string, string>,
): Set<string> {
	const effectfulBindings = new Set<string>();

	for (const statement of sourceFile.statements) {
		if (!ts.isImportDeclaration(statement)) continue;

		const moduleSpecifier = statement.moduleSpecifier;
		if (!ts.isStringLiteral(moduleSpecifier)) continue;

		const moduleName = moduleSpecifier.text;
		if (!EFFECTFUL_MODULES.has(moduleName)) continue;

		// Collect all imported bindings
		const clause = statement.importClause;
		if (!clause) continue;

		// Default import
		if (clause.name) {
			effectfulBindings.add(clause.name.text);
		}

		// Named imports
		if (clause.namedBindings) {
			if (ts.isNamedImports(clause.namedBindings)) {
				for (const element of clause.namedBindings.elements) {
					effectfulBindings.add(element.name.text);
				}
			} else if (ts.isNamespaceImport(clause.namedBindings)) {
				effectfulBindings.add(clause.namedBindings.name.text);
			}
		}
	}

	let changed = true;
	while (changed) {
		changed = false;
		for (const statement of sourceFile.statements) {
			if (!ts.isVariableStatement(statement)) continue;

			for (const decl of statement.declarationList.declarations) {
				if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
				if (effectfulBindings.has(decl.name.text)) continue;

				if (isEffectfulExpression(decl.initializer, sourceFile, effectfulBindings)) {
					effectfulBindings.add(decl.name.text);
					changed = true;
				}
			}
		}
	}

	for (const [identifier, moduleName] of importedIdentifiers.entries()) {
		if (EFFECTFUL_MODULES.has(moduleName)) {
			effectfulBindings.add(identifier);
		}
	}

	return effectfulBindings;
}

/**
 * Collect all imported identifiers and their module sources.
 */
function collectImportedIdentifiers(sourceFile: ts.SourceFile): Map<string, string> {
	const identifiers = new Map<string, string>();

	for (const statement of sourceFile.statements) {
		if (!ts.isImportDeclaration(statement)) continue;

		const moduleSpecifier = statement.moduleSpecifier;
		if (!ts.isStringLiteral(moduleSpecifier)) continue;

		const moduleName = moduleSpecifier.text;
		const clause = statement.importClause;
		if (!clause) continue;

		if (clause.name) {
			identifiers.set(clause.name.text, moduleName);
		}

		if (clause.namedBindings) {
			if (ts.isNamedImports(clause.namedBindings)) {
				for (const element of clause.namedBindings.elements) {
					identifiers.set(element.name.text, moduleName);
				}
			} else if (ts.isNamespaceImport(clause.namedBindings)) {
				identifiers.set(clause.namedBindings.name.text, moduleName);
			}
		}
	}

	return identifiers;
}

/**
 * Find the function node (declaration or variable with arrow/function expression)
 * that matches the given function name.
 */
function findFunctionNode(sourceFile: ts.SourceFile, functionName: string): ts.Node | undefined {
	let found: ts.Node | undefined;

	function visit(node: ts.Node): void {
		if (found) return;

		// Function declarations
		if (ts.isFunctionDeclaration(node) && node.name?.text === functionName) {
			found = node;
			return;
		}

		// Variable declarations with arrow functions or function expressions
		if (ts.isVariableStatement(node)) {
			for (const decl of node.declarationList.declarations) {
				if (
					ts.isIdentifier(decl.name) &&
					decl.name.text === functionName &&
					decl.initializer &&
					(ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))
				) {
					found = decl.initializer;
					return;
				}
			}
		}

		// Method-style: ClassName.methodName
		if (functionName.includes(".")) {
			const [className, methodName] = functionName.split(".");
			if (ts.isClassDeclaration(node) && node.name?.text === className) {
				for (const member of node.members) {
					if (
						ts.isMethodDeclaration(member) &&
						member.name &&
						member.name.getText(sourceFile) === methodName
					) {
						found = member;
						return;
					}
				}
			}
		}

		ts.forEachChild(node, visit);
	}

	visit(sourceFile);
	return found;
}

/**
 * Check if any effectful import bindings are used within the function body.
 */
function checkEffectfulImportUsage(
	functionNode: ts.Node,
	sourceFile: ts.SourceFile,
	effectfulBindings: Set<string>,
	importedIdentifiers: Map<string, string>,
): string[] {
	const reasons: string[] = [];

	function visit(node: ts.Node): void {
		if (ts.isIdentifier(node)) {
			const name = node.text;
			if (effectfulBindings.has(name)) {
				const moduleName = importedIdentifiers.get(name) ?? "unknown";
				reasons.push(`uses "${name}" imported from effectful module "${moduleName}"`);
			}
		}
		ts.forEachChild(node, visit);
	}

	visit(functionNode);
	return reasons;
}

function isEffectfulExpression(
	expression: ts.Expression,
	sourceFile: ts.SourceFile,
	effectfulBindings: Set<string>,
): boolean {
	if (ts.isIdentifier(expression)) {
		return effectfulBindings.has(expression.text);
	}

	if (ts.isAwaitExpression(expression)) {
		return isEffectfulExpression(expression.expression, sourceFile, effectfulBindings);
	}

	if (ts.isCallExpression(expression) || ts.isNewExpression(expression)) {
		return isEffectfulCallee(expression.expression, sourceFile, effectfulBindings);
	}

	if (ts.isPropertyAccessExpression(expression)) {
		return isEffectfulCallee(expression, sourceFile, effectfulBindings);
	}

	return false;
}

function isEffectfulCallee(
	expression: ts.Expression,
	sourceFile: ts.SourceFile,
	effectfulBindings: Set<string>,
): boolean {
	if (ts.isIdentifier(expression)) {
		return effectfulBindings.has(expression.text);
	}

	if (ts.isPropertyAccessExpression(expression)) {
		const root = getPropertyAccessRoot(expression);
		if (root && effectfulBindings.has(root)) {
			return true;
		}
		const text = getPropertyAccessText(expression, sourceFile);
		return text !== undefined && EFFECTFUL_CALL_PATTERNS.has(text);
	}

	return false;
}

/**
 * Check for usage of effectful global identifiers (fetch, XMLHttpRequest, etc.)
 */
function checkEffectfulGlobals(functionNode: ts.Node, sourceFile: ts.SourceFile): string[] {
	const reasons: string[] = [];

	function visit(node: ts.Node): void {
		// Check call expressions: fetch(...), new XMLHttpRequest(), etc.
		if (ts.isCallExpression(node)) {
			const expr = node.expression;
			if (ts.isIdentifier(expr) && EFFECTFUL_GLOBALS.has(expr.text)) {
				reasons.push(`calls effectful global "${expr.text}"`);
			}
		}

		// Check new expressions: new XMLHttpRequest(), new WebSocket()
		if (ts.isNewExpression(node)) {
			const expr = node.expression;
			if (ts.isIdentifier(expr) && EFFECTFUL_GLOBALS.has(expr.text)) {
				reasons.push(`constructs effectful global "${expr.text}"`);
			}
		}

		// Check identifier references to effectful globals (e.g., passing fetch as arg)
		if (
			ts.isIdentifier(node) &&
			EFFECTFUL_GLOBALS.has(node.text) &&
			!ts.isCallExpression(node.parent) &&
			!ts.isNewExpression(node.parent)
		) {
			// Only flag if it's a standalone reference (not already caught by call/new)
			const parent = node.parent;
			if (parent && ts.isCallExpression(parent) && parent.expression === node) {
				// Already handled above
			} else if (parent && ts.isNewExpression(parent) && parent.expression === node) {
				// Already handled above
			}
			// We don't flag mere references to avoid noise; the call check suffices
		}

		ts.forEachChild(node, visit);
	}

	visit(functionNode);
	return reasons;
}

/**
 * Check for effectful call patterns like process.exit(), console.log(), etc.
 */
function checkEffectfulCallPatterns(functionNode: ts.Node, sourceFile: ts.SourceFile): string[] {
	const reasons: string[] = [];

	function visit(node: ts.Node): void {
		if (ts.isCallExpression(node)) {
			const callText = getCallExpressionText(node.expression, sourceFile);
			if (callText && EFFECTFUL_CALL_PATTERNS.has(callText)) {
				reasons.push(`calls effectful pattern "${callText}"`);
			}
		}
		ts.forEachChild(node, visit);
	}

	visit(functionNode);
	return reasons;
}

/**
 * Check for process.env access (property access on process.env).
 */
function checkProcessEnvAccess(functionNode: ts.Node, sourceFile: ts.SourceFile): string[] {
	const reasons: string[] = [];

	function visit(node: ts.Node): void {
		if (ts.isPropertyAccessExpression(node)) {
			const objText = getPropertyAccessText(node, sourceFile);
			if (objText?.startsWith("process.env")) {
				reasons.push("accesses process.env (environment-dependent)");
			}
		}

		// Also check element access: process.env["KEY"]
		if (ts.isElementAccessExpression(node)) {
			const expr = node.expression;
			if (ts.isPropertyAccessExpression(expr)) {
				const text = getPropertyAccessText(expr, sourceFile);
				if (text === "process.env") {
					reasons.push("accesses process.env (environment-dependent)");
				}
			}
		}

		ts.forEachChild(node, visit);
	}

	visit(functionNode);
	// Deduplicate
	return [...new Set(reasons)];
}

/**
 * Check for global variable mutation (assignments to identifiers not declared locally).
 */
function checkGlobalMutation(functionNode: ts.Node, sourceFile: ts.SourceFile): string[] {
	const reasons: string[] = [];

	// Collect locally declared variables in the function
	const localDeclarations = new Set<string>();
	collectLocalDeclarations(functionNode, localDeclarations);

	// Also include function parameters as "local"
	if (
		ts.isFunctionDeclaration(functionNode) ||
		ts.isFunctionExpression(functionNode) ||
		ts.isArrowFunction(functionNode) ||
		ts.isMethodDeclaration(functionNode)
	) {
		const fn = functionNode as
			| ts.FunctionDeclaration
			| ts.FunctionExpression
			| ts.ArrowFunction
			| ts.MethodDeclaration;
		for (const param of fn.parameters) {
			if (ts.isIdentifier(param.name)) {
				localDeclarations.add(param.name.text);
			}
		}
	}

	function visit(node: ts.Node): void {
		// Assignment expressions: x = ...
		if (ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind)) {
			const left = node.left;
			if (ts.isIdentifier(left) && !localDeclarations.has(left.text)) {
				reasons.push(`mutates non-local variable "${left.text}"`);
			}
		}

		// Prefix/postfix increment/decrement on non-local
		if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
			if (
				node.operator === ts.SyntaxKind.PlusPlusToken ||
				node.operator === ts.SyntaxKind.MinusMinusToken
			) {
				const operand = node.operand;
				if (ts.isIdentifier(operand) && !localDeclarations.has(operand.text)) {
					reasons.push(`mutates non-local variable "${operand.text}"`);
				}
			}
		}

		ts.forEachChild(node, visit);
	}

	visit(functionNode);
	return [...new Set(reasons)];
}

/**
 * Check for closure over mutable state (references to outer-scope let/var variables).
 */
function checkClosureOverMutableState(functionNode: ts.Node, sourceFile: ts.SourceFile): string[] {
	const reasons: string[] = [];

	// Collect mutable outer-scope declarations (let/var at file level or enclosing scope)
	const outerMutableDecls = collectOuterMutableDeclarations(functionNode, sourceFile);

	// Collect locally declared variables in the function
	const localDeclarations = new Set<string>();
	collectLocalDeclarations(functionNode, localDeclarations);

	// Add function parameters as "local"
	if (
		ts.isFunctionDeclaration(functionNode) ||
		ts.isFunctionExpression(functionNode) ||
		ts.isArrowFunction(functionNode) ||
		ts.isMethodDeclaration(functionNode)
	) {
		const fn = functionNode as
			| ts.FunctionDeclaration
			| ts.FunctionExpression
			| ts.ArrowFunction
			| ts.MethodDeclaration;
		for (const param of fn.parameters) {
			if (ts.isIdentifier(param.name)) {
				localDeclarations.add(param.name.text);
			}
		}
	}

	function visit(node: ts.Node): void {
		if (ts.isIdentifier(node)) {
			const name = node.text;
			if (outerMutableDecls.has(name) && !localDeclarations.has(name)) {
				reasons.push(
					`references mutable outer-scope variable "${name}" (closure over mutable state)`,
				);
			}
		}
		ts.forEachChild(node, visit);
	}

	visit(functionNode);
	return [...new Set(reasons)];
}

/**
 * Check for nondeterministic patterns: Date.now(), new Date(), Math.random(), etc.
 */
function checkNondeterministic(functionNode: ts.Node, sourceFile: ts.SourceFile): string[] {
	const reasons: string[] = [];

	function visit(node: ts.Node): void {
		// Call expressions: Date.now(), Math.random(), etc.
		if (ts.isCallExpression(node)) {
			const callText = getCallExpressionText(node.expression, sourceFile);
			if (callText && NONDETERMINISTIC_CALL_PATTERNS.has(callText)) {
				reasons.push(`calls nondeterministic "${callText}()"`);
			}
		}

		// New expressions: new Date()
		if (ts.isNewExpression(node)) {
			const expr = node.expression;
			if (ts.isIdentifier(expr) && NONDETERMINISTIC_NEW_EXPRESSIONS.has(expr.text)) {
				// new Date() with no args or Date-only args is nondeterministic
				// new Date(specificTimestamp) could be deterministic, but conservative
				reasons.push(`constructs "new ${expr.text}()" (nondeterministic)`);
			}
		}

		ts.forEachChild(node, visit);
	}

	visit(functionNode);
	return [...new Set(reasons)];
}

/**
 * Check transitive impurity: if any called function is classified as effectful/nondeterministic,
 * propagate that classification.
 */
function checkTransitiveImpurity(
	functionNode: ts.Node,
	sourceFile: ts.SourceFile,
	classifiedCallees: Map<string, PurityClassification>,
): { effectful: string[]; nondeterministic: string[] } {
	const effectful: string[] = [];
	const nondeterministic: string[] = [];

	function visit(node: ts.Node): void {
		if (ts.isCallExpression(node)) {
			const expr = node.expression;
			let calleeName: string | undefined;

			if (ts.isIdentifier(expr)) {
				calleeName = expr.text;
			} else if (ts.isPropertyAccessExpression(expr)) {
				// Could be obj.method — check if the full name matches
				calleeName = getPropertyAccessText(expr, sourceFile);
			}

			if (calleeName && classifiedCallees.has(calleeName)) {
				const calleeClass = classifiedCallees.get(calleeName);
				if (calleeClass === "effectful") {
					effectful.push(`calls effectful function "${calleeName}" (transitive impurity)`);
				} else if (calleeClass === "nondeterministic") {
					nondeterministic.push(`calls nondeterministic function "${calleeName}" (transitive)`);
				}
			}
		}
		ts.forEachChild(node, visit);
	}

	visit(functionNode);
	return { effectful: [...new Set(effectful)], nondeterministic: [...new Set(nondeterministic)] };
}

// --- Utility helpers ---

function getCallExpressionText(expr: ts.Expression, sourceFile: ts.SourceFile): string | undefined {
	if (ts.isPropertyAccessExpression(expr)) {
		return getPropertyAccessText(expr, sourceFile);
	}
	return undefined;
}

function getPropertyAccessText(
	node: ts.PropertyAccessExpression,
	sourceFile: ts.SourceFile,
): string | undefined {
	const parts: string[] = [];
	let current: ts.Expression = node;

	while (ts.isPropertyAccessExpression(current)) {
		parts.unshift(current.name.text);
		current = current.expression;
	}

	if (ts.isIdentifier(current)) {
		parts.unshift(current.text);
		return parts.join(".");
	}

	return undefined;
}

function getPropertyAccessRoot(node: ts.PropertyAccessExpression): string | undefined {
	let current: ts.Expression = node;

	while (ts.isPropertyAccessExpression(current)) {
		current = current.expression;
	}

	return ts.isIdentifier(current) ? current.text : undefined;
}

function collectLocalDeclarations(node: ts.Node, declarations: Set<string>): void {
	function visit(child: ts.Node): void {
		// Don't descend into nested functions — their declarations are their own scope
		if (
			ts.isFunctionDeclaration(child) ||
			ts.isFunctionExpression(child) ||
			ts.isArrowFunction(child)
		) {
			// Only skip if this is a nested function, not the root function
			if (child !== node) return;
		}

		if (ts.isVariableDeclaration(child) && ts.isIdentifier(child.name)) {
			declarations.add(child.name.text);
		}

		ts.forEachChild(child, visit);
	}

	ts.forEachChild(node, visit);
}

function collectOuterMutableDeclarations(
	functionNode: ts.Node,
	sourceFile: ts.SourceFile,
): Set<string> {
	const mutableDecls = new Set<string>();

	// Walk the source file's top-level statements for let/var declarations
	for (const statement of sourceFile.statements) {
		if (ts.isVariableStatement(statement)) {
			const declList = statement.declarationList;
			const isMutable =
				(declList.flags & ts.NodeFlags.Let) !== 0 || (declList.flags & ts.NodeFlags.Const) === 0; // var if not const and not let

			// Actually: NodeFlags.Let = let, no flags on declarationList = var, NodeFlags.Const = const
			// Let or var (not const) is mutable
			const isConst = (declList.flags & ts.NodeFlags.Const) !== 0;

			if (!isConst) {
				for (const decl of declList.declarations) {
					if (ts.isIdentifier(decl.name)) {
						// Only include if the declaration is NOT inside the function itself
						if (!isDescendantOf(decl, functionNode)) {
							mutableDecls.add(decl.name.text);
						}
					}
				}
			}
		}
	}

	return mutableDecls;
}

function isDescendantOf(node: ts.Node, ancestor: ts.Node): boolean {
	let current: ts.Node | undefined = node;
	while (current) {
		if (current === ancestor) return true;
		current = current.parent;
	}
	return false;
}

function isAssignmentOperator(kind: ts.SyntaxKind): boolean {
	return (
		kind === ts.SyntaxKind.EqualsToken ||
		kind === ts.SyntaxKind.PlusEqualsToken ||
		kind === ts.SyntaxKind.MinusEqualsToken ||
		kind === ts.SyntaxKind.AsteriskEqualsToken ||
		kind === ts.SyntaxKind.SlashEqualsToken ||
		kind === ts.SyntaxKind.PercentEqualsToken ||
		kind === ts.SyntaxKind.AmpersandEqualsToken ||
		kind === ts.SyntaxKind.BarEqualsToken ||
		kind === ts.SyntaxKind.CaretEqualsToken ||
		kind === ts.SyntaxKind.LessThanLessThanEqualsToken ||
		kind === ts.SyntaxKind.GreaterThanGreaterThanEqualsToken ||
		kind === ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken ||
		kind === ts.SyntaxKind.AsteriskAsteriskEqualsToken ||
		kind === ts.SyntaxKind.BarBarEqualsToken ||
		kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken ||
		kind === ts.SyntaxKind.QuestionQuestionEqualsToken
	);
}
