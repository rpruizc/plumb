/**
 * Input redaction utilities.
 *
 * Before persisting minimalInput, any string values longer than
 * MAX_STRING_LENGTH are hashed with SHA-256 to prevent PII retention.
 */

import { createHash } from "node:crypto";

const MAX_STRING_LENGTH = 100;

/**
 * Recursively redacts long string values in a JSON-serializable value.
 * Strings longer than 100 chars are replaced with their SHA-256 hash
 * prefixed with "redacted:sha256:".
 *
 * Pure function (no IO, no mutation of input).
 */
export function redactInput(value: unknown): unknown {
	if (value === null || value === undefined) {
		return value;
	}

	if (typeof value === "string") {
		if (value.length > MAX_STRING_LENGTH) {
			const hash = createHash("sha256").update(value).digest("hex");
			return `redacted:sha256:${hash}`;
		}
		return value;
	}

	if (typeof value === "number" || typeof value === "boolean") {
		return value;
	}

	if (Array.isArray(value)) {
		return value.map(redactInput);
	}

	if (typeof value === "object") {
		const result: Record<string, unknown> = {};
		for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
			result[key] = redactInput(val);
		}
		return result;
	}

	// For other types (bigint, symbol, function), convert to string representation
	return String(value);
}
