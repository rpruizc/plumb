/**
 * TypeScript AST analyzer.
 * Given source code as a string, identifies exported functions and methods,
 * their line ranges, signatures, and export types.
 * Uses the TypeScript compiler API with in-memory source files (no disk IO).
 */

import ts from "typescript";

export interface ExportedFunction {
	name: string;
	signature: string;
	kind: "function" | "method";
	exportType: "named" | "default";
	/** 1-based start line */
	startLine: number;
	/** 1-based end line */
	endLine: number;
}

/**
 * Analyze TypeScript/JavaScript source code and return all exported functions/methods.
 * Returns an empty array on syntax errors (graceful degradation).
 */
export function analyzeSource(
	sourceCode: string,
	fileName: string,
): { exports: ExportedFunction[]; hasSyntaxError: boolean } {
	// Create an in-memory compiler host
	const sourceFile = ts.createSourceFile(
		fileName,
		sourceCode,
		ts.ScriptTarget.ESNext,
		true,
		fileName.endsWith(".tsx") || fileName.endsWith(".jsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
	);

	// Check for syntax errors
	// We use a lightweight parse-only diagnostic check
	const hasSyntaxError = checkForSyntaxErrors(sourceCode, fileName);

	if (hasSyntaxError) {
		// Attempt best-effort extraction even with errors
		// but flag the syntax error
	}

	const exports: ExportedFunction[] = [];

	// Walk the AST
	visitNode(sourceFile, sourceFile, exports);

	return { exports, hasSyntaxError };
}

function checkForSyntaxErrors(sourceCode: string, fileName: string): boolean {
	const compilerHost: ts.CompilerHost = {
		getSourceFile: (name) => {
			if (name === fileName) {
				return ts.createSourceFile(name, sourceCode, ts.ScriptTarget.ESNext, true);
			}
			// Return empty source for unknown files (lib files etc)
			return ts.createSourceFile(name, "", ts.ScriptTarget.ESNext, true);
		},
		getDefaultLibFileName: () => "lib.d.ts",
		writeFile: () => {},
		getCurrentDirectory: () => "/",
		getCanonicalFileName: (f) => f,
		useCaseSensitiveFileNames: () => true,
		getNewLine: () => "\n",
		fileExists: (name) => name === fileName,
		readFile: () => undefined,
	};

	const program = ts.createProgram(
		[fileName],
		{
			noEmit: true,
			allowJs: true,
			target: ts.ScriptTarget.ESNext,
			module: ts.ModuleKind.ESNext,
		},
		compilerHost,
	);

	const diagnostics = program.getSyntacticDiagnostics();
	return diagnostics.length > 0;
}

function visitNode(node: ts.Node, sourceFile: ts.SourceFile, exports: ExportedFunction[]): void {
	// Exported function declarations
	if (ts.isFunctionDeclaration(node) && node.name) {
		const modifiers = ts.getModifiers(node);
		const isExported = modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
		const isDefault = modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ?? false;

		if (isExported) {
			const signature = buildFunctionSignature(node, sourceFile);
			const startLine =
				sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
			const endLine = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line + 1;

			exports.push({
				name: node.name.text,
				signature,
				kind: "function",
				exportType: isDefault ? "default" : "named",
				startLine,
				endLine,
			});
		}
	}

	// Exported class with methods
	if (ts.isClassDeclaration(node) && node.name) {
		const modifiers = ts.getModifiers(node);
		const isExported = modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
		const isDefault = modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ?? false;

		if (isExported) {
			for (const member of node.members) {
				if (ts.isMethodDeclaration(member) && member.name) {
					const methodName = member.name.getText(sourceFile);
					const signature = buildMethodSignature(node.name.text, member, sourceFile);
					const startLine =
						sourceFile.getLineAndCharacterOfPosition(member.getStart(sourceFile)).line + 1;
					const endLine = sourceFile.getLineAndCharacterOfPosition(member.getEnd()).line + 1;

					exports.push({
						name: `${node.name.text}.${methodName}`,
						signature,
						kind: "method",
						exportType: isDefault ? "default" : "named",
						startLine,
						endLine,
					});
				}
			}
		}
	}

	// Handle `export default function name(...)` without export keyword on function itself
	if (ts.isExportAssignment(node) && !node.isExportEquals) {
		// export default <expression> — we handle if it's a function expression
		const expr = node.expression;
		if (ts.isFunctionExpression(expr) && expr.name) {
			const signature = buildFunctionSignature(expr, sourceFile);
			const startLine =
				sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
			const endLine = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line + 1;

			exports.push({
				name: expr.name.text,
				signature,
				kind: "function",
				exportType: "default",
				startLine,
				endLine,
			});
		}
	}

	// Handle exported variable declarations with arrow functions
	if (ts.isVariableStatement(node)) {
		const modifiers = ts.getModifiers(node);
		const isExported = modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;

		if (isExported) {
			for (const decl of node.declarationList.declarations) {
				if (
					ts.isIdentifier(decl.name) &&
					decl.initializer &&
					(ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))
				) {
					const signature = buildArrowSignature(decl, sourceFile);
					const startLine =
						sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
					const endLine = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line + 1;

					exports.push({
						name: decl.name.text,
						signature,
						kind: "function",
						exportType: "named",
						startLine,
						endLine,
					});
				}
			}
		}
	}

	ts.forEachChild(node, (child) => visitNode(child, sourceFile, exports));
}

function buildFunctionSignature(
	node: ts.FunctionDeclaration | ts.FunctionExpression,
	sourceFile: ts.SourceFile,
): string {
	const name = node.name?.text ?? "anonymous";
	const typeParams = node.typeParameters
		? `<${node.typeParameters.map((tp) => tp.getText(sourceFile)).join(", ")}>`
		: "";
	const params = node.parameters.map((p) => p.getText(sourceFile)).join(", ");
	const returnType = node.type ? `: ${node.type.getText(sourceFile)}` : "";
	const asyncKeyword = node.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
		? "async "
		: "";
	return `${asyncKeyword}function ${name}${typeParams}(${params})${returnType}`;
}

function buildMethodSignature(
	className: string,
	node: ts.MethodDeclaration,
	sourceFile: ts.SourceFile,
): string {
	const methodName = node.name.getText(sourceFile);
	const typeParams = node.typeParameters
		? `<${node.typeParameters.map((tp) => tp.getText(sourceFile)).join(", ")}>`
		: "";
	const params = node.parameters.map((p) => p.getText(sourceFile)).join(", ");
	const returnType = node.type ? `: ${node.type.getText(sourceFile)}` : "";
	const asyncKeyword = node.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
		? "async "
		: "";
	return `${className}.${asyncKeyword}${methodName}${typeParams}(${params})${returnType}`;
}

function buildArrowSignature(decl: ts.VariableDeclaration, sourceFile: ts.SourceFile): string {
	const name = (decl.name as ts.Identifier).text;
	const init = decl.initializer as ts.ArrowFunction | ts.FunctionExpression;
	const typeParams = init.typeParameters
		? `<${init.typeParameters.map((tp) => tp.getText(sourceFile)).join(", ")}>`
		: "";
	const params = init.parameters.map((p) => p.getText(sourceFile)).join(", ");
	const returnType = init.type ? `: ${init.type.getText(sourceFile)}` : "";
	return `const ${name}${typeParams} = (${params})${returnType}`;
}
