/**
 * Type parser: converts TypeScript type strings into a TypeNode AST.
 *
 * Pure function — no IO. Handles:
 * - Primitives: number, string, boolean, null, undefined, unknown, any, never
 * - Arrays: T[] and Array<T>
 * - Objects: { key: T; key2?: T2 }
 * - Unions: T | U
 * - Optional: T | undefined
 * - Tuples: [T, U]
 * - Recursive/nested types (with depth limit)
 */

import type { ObjectProperty, TypeNode } from "./types.js";

/**
 * Parse a TypeScript type string into a TypeNode AST.
 * Returns { kind: "unknown" } for unparseable types (safe fallback).
 */
export function parseTypeString(typeStr: string, maxDepth = 10): TypeNode {
	const trimmed = typeStr.trim();
	if (trimmed === "") return { kind: "unknown" };
	return parseType(trimmed, 0, maxDepth);
}

function parseType(input: string, depth: number, maxDepth: number): TypeNode {
	if (depth > maxDepth) return { kind: "unknown" };

	const trimmed = input.trim();

	// Check for union types at the top level (split on | that's not inside brackets)
	const unionMembers = splitUnion(trimmed);
	if (unionMembers.length > 1) {
		const members = unionMembers.map((m) => parseType(m.trim(), depth + 1, maxDepth));

		// Check if it's T | undefined (optional)
		const undefinedIdx = members.findIndex(
			(m) => m.kind === "primitive" && m.type === "undefined",
		);
		if (undefinedIdx !== -1 && members.length === 2) {
			const otherIdx = undefinedIdx === 0 ? 1 : 0;
			return { kind: "optional", inner: members[otherIdx]! };
		}

		return { kind: "union", members };
	}

	// Primitives
	switch (trimmed) {
		case "number":
			return { kind: "primitive", type: "number" };
		case "string":
			return { kind: "primitive", type: "string" };
		case "boolean":
			return { kind: "primitive", type: "boolean" };
		case "null":
			return { kind: "primitive", type: "null" };
		case "undefined":
			return { kind: "primitive", type: "undefined" };
		case "unknown":
			return { kind: "unknown" };
		case "any":
			return { kind: "any" };
		case "never":
			return { kind: "never" };
		case "void":
			return { kind: "primitive", type: "undefined" };
	}

	// String literals
	if (
		(trimmed.startsWith("'") && trimmed.endsWith("'")) ||
		(trimmed.startsWith('"') && trimmed.endsWith('"'))
	) {
		return { kind: "literal", value: trimmed.slice(1, -1) };
	}

	// Number literals
	if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
		return { kind: "literal", value: Number(trimmed) };
	}

	// Boolean literals
	if (trimmed === "true") return { kind: "literal", value: true };
	if (trimmed === "false") return { kind: "literal", value: false };

	// Array<T> syntax
	const arrayGenericMatch = trimmed.match(/^Array<(.+)>$/);
	if (arrayGenericMatch) {
		const element = parseType(arrayGenericMatch[1]!, depth + 1, maxDepth);
		return { kind: "array", element };
	}

	// T[] syntax (handle nested — need to find the last [])
	if (trimmed.endsWith("[]")) {
		const inner = trimmed.slice(0, -2);
		// Handle parenthesized arrays like (T | U)[]
		const element = parseType(
			inner.startsWith("(") && inner.endsWith(")") ? inner.slice(1, -1) : inner,
			depth + 1,
			maxDepth,
		);
		return { kind: "array", element };
	}

	// Tuple [T, U, ...]
	if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
		const inner = trimmed.slice(1, -1);
		if (inner.trim() === "") return { kind: "tuple", elements: [] };
		const elements = splitComma(inner).map((e) => parseType(e.trim(), depth + 1, maxDepth));
		return { kind: "tuple", elements };
	}

	// Object type { key: T; key2?: T2 }
	if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
		const inner = trimmed.slice(1, -1).trim();
		if (inner === "") return { kind: "object", properties: [] };
		const properties = parseObjectProperties(inner, depth + 1, maxDepth);
		return { kind: "object", properties };
	}

	// Parenthesized type
	if (trimmed.startsWith("(") && trimmed.endsWith(")")) {
		return parseType(trimmed.slice(1, -1), depth, maxDepth);
	}

	// Unknown/unrecognized type — safe fallback
	return { kind: "unknown" };
}

/**
 * Split a type string on top-level | characters (not inside brackets).
 */
function splitUnion(input: string): string[] {
	const parts: string[] = [];
	let current = "";
	let depth = 0;

	for (let i = 0; i < input.length; i++) {
		const ch = input[i]!;
		if (ch === "(" || ch === "[" || ch === "{" || ch === "<") {
			depth++;
			current += ch;
		} else if (ch === ")" || ch === "]" || ch === "}" || ch === ">") {
			depth--;
			current += ch;
		} else if (ch === "|" && depth === 0) {
			parts.push(current);
			current = "";
		} else {
			current += ch;
		}
	}
	parts.push(current);
	return parts;
}

/**
 * Split on commas at the top level (not inside brackets).
 */
function splitComma(input: string): string[] {
	const parts: string[] = [];
	let current = "";
	let depth = 0;

	for (let i = 0; i < input.length; i++) {
		const ch = input[i]!;
		if (ch === "(" || ch === "[" || ch === "{" || ch === "<") {
			depth++;
			current += ch;
		} else if (ch === ")" || ch === "]" || ch === "}" || ch === ">") {
			depth--;
			current += ch;
		} else if (ch === "," && depth === 0) {
			parts.push(current);
			current = "";
		} else {
			current += ch;
		}
	}
	parts.push(current);
	return parts;
}

/**
 * Parse object properties from the inner content of { ... }.
 */
function parseObjectProperties(
	inner: string,
	depth: number,
	maxDepth: number,
): ObjectProperty[] {
	const properties: ObjectProperty[] = [];

	// Split on ; or , at top level
	const entries = splitSemicolonOrComma(inner);

	for (const entry of entries) {
		const trimmed = entry.trim();
		if (trimmed === "") continue;

		// Match: name?: type or name: type
		const match = trimmed.match(/^(\w+)(\?)?:\s*(.+)$/);
		if (match) {
			const name = match[1]!;
			const optional = match[2] === "?";
			const typeStr = match[3]!;
			properties.push({
				name,
				type: parseType(typeStr, depth, maxDepth),
				optional,
			});
		}
	}

	return properties;
}

/**
 * Split on ; or , at the top level.
 */
function splitSemicolonOrComma(input: string): string[] {
	const parts: string[] = [];
	let current = "";
	let depth = 0;

	for (let i = 0; i < input.length; i++) {
		const ch = input[i]!;
		if (ch === "(" || ch === "[" || ch === "{" || ch === "<") {
			depth++;
			current += ch;
		} else if (ch === ")" || ch === "]" || ch === "}" || ch === ">") {
			depth--;
			current += ch;
		} else if ((ch === ";" || ch === ",") && depth === 0) {
			parts.push(current);
			current = "";
		} else {
			current += ch;
		}
	}
	if (current.trim()) parts.push(current);
	return parts;
}
