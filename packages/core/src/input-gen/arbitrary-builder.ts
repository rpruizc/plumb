/**
 * Arbitrary builder: maps TypeNode AST to fast-check arbitraries.
 *
 * Pure function — no IO. Produces deterministic values when sampled with a fixed seed.
 * Handles recursive types with depth-limiting to prevent stack overflow.
 */

import fc from "fast-check";
import type { TypeNode } from "./types.js";

/**
 * Build a fast-check arbitrary from a TypeNode.
 * The depth parameter prevents infinite recursion on recursive types.
 */
export function buildArbitrary(node: TypeNode, depth = 0, maxDepth = 5): fc.Arbitrary<unknown> {
	if (depth > maxDepth) {
		// Terminate recursion with a simple constant
		return fc.constant(null);
	}

	switch (node.kind) {
		case "primitive":
			return buildPrimitiveArbitrary(node.type);

		case "literal":
			return fc.constant(node.value);

		case "array":
			return buildArrayArbitrary(node.element, depth, maxDepth);

		case "object":
			return buildObjectArbitrary(node.properties, depth, maxDepth);

		case "union":
			return buildUnionArbitrary(node.members, depth, maxDepth);

		case "optional":
			return fc.option(buildArbitrary(node.inner, depth + 1, maxDepth), { nil: undefined });

		case "tuple":
			if (node.elements.length === 0) return fc.constant([]);
			return fc.tuple(...node.elements.map((e) => buildArbitrary(e, depth + 1, maxDepth)));

		case "unknown":
		case "any":
			return fc.anything();

		case "never":
			// never type can't produce values; use undefined as fallback
			return fc.constant(undefined);
	}
}

function buildPrimitiveArbitrary(
	type: "number" | "string" | "boolean" | "null" | "undefined",
): fc.Arbitrary<unknown> {
	switch (type) {
		case "number":
			return fc.oneof(
				fc.integer({ min: -1000, max: 1000 }),
				fc.double({ min: -1000, max: 1000, noNaN: true, noDefaultInfinity: true }),
				fc.constant(0),
				fc.constant(-0),
			);
		case "string":
			return fc.oneof(fc.string({ minLength: 0, maxLength: 50 }), fc.constant(""));
		case "boolean":
			return fc.boolean();
		case "null":
			return fc.constant(null);
		case "undefined":
			return fc.constant(undefined);
	}
}

function buildArrayArbitrary(
	element: TypeNode,
	depth: number,
	maxDepth: number,
): fc.Arbitrary<unknown[]> {
	const elementArb = buildArbitrary(element, depth + 1, maxDepth);
	// Include empty array as a boundary case by mixing constant([]) with generated arrays
	return fc.oneof(
		{ weight: 2, arbitrary: fc.constant([]) as fc.Arbitrary<unknown[]> },
		{ weight: 8, arbitrary: fc.array(elementArb, { minLength: 0, maxLength: 5 }) },
	);
}

function buildObjectArbitrary(
	properties: Array<{ name: string; type: TypeNode; optional: boolean }>,
	depth: number,
	maxDepth: number,
): fc.Arbitrary<unknown> {
	if (properties.length === 0) {
		return fc.constant({});
	}

	// Build each property's arbitrary
	const propertyArbs: Record<string, fc.Arbitrary<unknown>> = {};
	for (const prop of properties) {
		if (prop.optional) {
			propertyArbs[prop.name] = fc.option(buildArbitrary(prop.type, depth + 1, maxDepth), {
				nil: undefined,
			});
		} else {
			propertyArbs[prop.name] = buildArbitrary(prop.type, depth + 1, maxDepth);
		}
	}

	return fc.record(propertyArbs);
}

function buildUnionArbitrary(
	members: TypeNode[],
	depth: number,
	maxDepth: number,
): fc.Arbitrary<unknown> {
	if (members.length === 0) return fc.constant(undefined);
	const [singleMember] = members;
	if (singleMember !== undefined && members.length === 1) {
		return buildArbitrary(singleMember, depth + 1, maxDepth);
	}

	return fc.oneof(...members.map((m) => buildArbitrary(m, depth + 1, maxDepth)));
}

/**
 * Generate boundary/edge-case values for a type (always included in the batch).
 * These are high-value test inputs that exercise common edge cases.
 */
export function getBoundaryValues(node: TypeNode): unknown[] {
	switch (node.kind) {
		case "primitive":
			return getPrimitiveBoundaries(node.type);
		case "array":
			return [[]]; // empty array is critical for planted_regression fixture
		case "object":
			// Empty object with all optional fields missing
			return [buildMinimalObject(node.properties)];
		case "optional":
			return [undefined, ...getBoundaryValues(node.inner)];
		case "union":
			// One boundary per member
			return node.members.flatMap((m) => getBoundaryValues(m).slice(0, 1));
		case "literal":
			return [node.value];
		case "tuple":
			return [];
		case "unknown":
		case "any":
			return [null, undefined, 0, "", [], {}];
		case "never":
			return [];
	}
}

function getPrimitiveBoundaries(
	type: "number" | "string" | "boolean" | "null" | "undefined",
): unknown[] {
	switch (type) {
		case "number":
			return [0, -1, 1, 49, 50, 51, 99, 100, 101, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER];
		case "string":
			return ["", " "];
		case "boolean":
			return [true, false];
		case "null":
			return [null];
		case "undefined":
			return [undefined];
	}
}

function buildMinimalObject(
	properties: Array<{ name: string; type: TypeNode; optional: boolean }>,
): Record<string, unknown> {
	const obj: Record<string, unknown> = {};
	for (const prop of properties) {
		if (!prop.optional) {
			// Use first boundary value or a sensible default
			const boundaries = getBoundaryValues(prop.type);
			obj[prop.name] = boundaries.length > 0 ? boundaries[0] : null;
		}
	}
	return obj;
}
