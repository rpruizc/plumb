/**
 * Computes a stable change identity for a behavioral change.
 *
 * The identity is a SHA-256 hash of the normalized semantic components:
 * - Repository ID (scopes identity to a repo)
 * - Normalized function identity (functionName + filePath)
 * - Normalized behavioral signature (diffKind + base/head result signatures)
 *
 * The key is deliberately independent of:
 * - Run ID, PR number, seed, timestamps
 * - Specific input values that triggered the change
 * - Surrounding code changes (only the function identity matters)
 */

import { createHash } from "node:crypto";
import type { ChangeIdentityInput } from "./types.js";

/**
 * Normalizes the function identity by stripping path variations
 * while preserving semantic identity.
 */
function normalizeFunctionIdentity(functionName: string, filePath: string): string {
	// Normalize path separators and remove leading ./ or /
	const normalizedPath = filePath
		.replace(/\\/g, "/")
		.replace(/^\.\//, "")
		.replace(/^\//, "");

	// Trim whitespace from function name
	const normalizedName = functionName.trim();

	return `${normalizedPath}::${normalizedName}`;
}

/**
 * Normalizes a behavioral signature string.
 * Trims whitespace and lowercases for consistent hashing.
 */
function normalizeBehavioralSignature(signature: string): string {
	return signature.trim().toLowerCase();
}

/**
 * Computes a stable change identity (SHA-256 hash).
 *
 * Pure function: same inputs always produce the same output.
 * No IO, no randomness, no timestamps.
 */
export function computeChangeIdentity(input: ChangeIdentityInput): string {
	const functionIdentity = normalizeFunctionIdentity(input.functionName, input.filePath);
	const baseSig = normalizeBehavioralSignature(input.baseResultSignature);
	const headSig = normalizeBehavioralSignature(input.headResultSignature);
	const diffKind = input.diffKind.trim().toLowerCase();

	// Construct the canonical string to hash
	// Format: repoId|functionIdentity|diffKind|baseSig|headSig
	const canonical = [
		String(input.repoId),
		functionIdentity,
		diffKind,
		baseSig,
		headSig,
	].join("|");

	return createHash("sha256").update(canonical).digest("hex");
}
