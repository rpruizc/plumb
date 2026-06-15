/**
 * File classification logic.
 * Determines whether a file is analyzable (TS/JS source) or should be skipped.
 * Pure function — no IO.
 */

import type { SkipReason } from "@plumb/schemas";

/** Extensions considered analyzable */
const ANALYZABLE_EXTENSIONS = new Set([
	".ts",
	".tsx",
	".js",
	".jsx",
	".mts",
	".cts",
	".mjs",
	".cjs",
]);

/** Patterns for config files */
const CONFIG_PATTERNS = [
	/\.config\.(ts|js|mjs|cjs)$/,
	/tsconfig.*\.json$/,
	/\.eslintrc/,
	/\.prettierrc/,
	/biome\.json$/,
	/package\.json$/,
	/pnpm-workspace\.yaml$/,
	/\.env/,
	/jest\.config/,
	/vitest\.config/,
	/webpack\.config/,
	/rollup\.config/,
	/vite\.config/,
];

/** Patterns for generated files */
const GENERATED_PATTERNS = [
	/\.generated\./,
	/\.g\.(ts|js)$/,
	/\/generated\//,
	/\.d\.ts$/,
	/lock\.yaml$/,
	/lock\.json$/,
	/package-lock\.json$/,
];

/** Patterns for markdown/docs */
const MARKDOWN_PATTERNS = [/\.md$/, /\.mdx$/, /\.txt$/, /\.rst$/];

/** Patterns for UI component files (React/Vue/Svelte) that are primarily rendering */
const UI_PATTERNS = [/\.vue$/, /\.svelte$/];

export type ClassifyResult = { analyzable: true } | { analyzable: false; reason: SkipReason };

/**
 * Classify a file path to determine if it should be analyzed.
 */
export function classifyFile(filePath: string): ClassifyResult {
	// Check markdown
	if (MARKDOWN_PATTERNS.some((p) => p.test(filePath))) {
		return { analyzable: false, reason: "markdown_file" };
	}

	// Check config files
	if (CONFIG_PATTERNS.some((p) => p.test(filePath))) {
		return { analyzable: false, reason: "config_file" };
	}

	// Check generated files
	if (GENERATED_PATTERNS.some((p) => p.test(filePath))) {
		return { analyzable: false, reason: "generated_file" };
	}

	// Check UI-only file extensions
	if (UI_PATTERNS.some((p) => p.test(filePath))) {
		return { analyzable: false, reason: "ui_component" };
	}

	// Check if it's a TS/JS file
	const ext = getExtension(filePath);
	if (!ANALYZABLE_EXTENSIONS.has(ext)) {
		return { analyzable: false, reason: "non_ts_js_file" };
	}

	return { analyzable: true };
}

function getExtension(filePath: string): string {
	const lastDot = filePath.lastIndexOf(".");
	if (lastDot === -1) return "";
	return filePath.slice(lastDot);
}
