/**
 * Runtime type validator: checks if a value conforms to a TypeNode.
 *
 * Used to validate LLM-generated inputs before including them in a batch.
 * Pure function — no IO.
 */

import type { TypeNode } from "./types.js";

/**
 * Check if a value conforms to the expected TypeNode at runtime.
 * Returns true if the value is valid for the type, false otherwise.
 */
export function validateValue(value: unknown, node: TypeNode): boolean {
	switch (node.kind) {
		case "primitive":
			return validatePrimitive(value, node.type);

		case "literal":
			return value === node.value;

		case "array":
			if (!Array.isArray(value)) return false;
			return value.every((item) => validateValue(item, node.element));

		case "object":
			if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
			const obj = value as Record<string, unknown>;
			for (const prop of node.properties) {
				if (prop.optional && !(prop.name in obj)) continue;
				if (!prop.optional && !(prop.name in obj)) return false;
				if (prop.name in obj) {
					if (!validateValue(obj[prop.name], prop.type)) return false;
				}
			}
			return true;

		case "union":
			return node.members.some((m) => validateValue(value, m));

		case "optional":
			if (value === undefined) return true;
			return validateValue(value, node.inner);

		case "tuple":
			if (!Array.isArray(value)) return false;
			if (value.length !== node.elements.length) return false;
			return node.elements.every((e, i) => validateValue(value[i], e));

		case "unknown":
		case "any":
			return true;

		case "never":
			return false;
	}
}

function validatePrimitive(
	value: unknown,
	type: "number" | "string" | "boolean" | "null" | "undefined",
): boolean {
	switch (type) {
		case "number":
			return typeof value === "number";
		case "string":
			return typeof value === "string";
		case "boolean":
			return typeof value === "boolean";
		case "null":
			return value === null;
		case "undefined":
			return value === undefined;
	}
}
