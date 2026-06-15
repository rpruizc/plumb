/**
 * Change detection — main entry point.
 * Given a unified diff and a map of head source files, produces a deterministic
 * target list of exported functions/methods that were changed or added.
 *
 * Pure function — no IO. Source code is passed in as strings.
 */

import type {
	AnalysisTarget,
	ChangeDetectionResult,
	SkippedFile,
	SourceFileMap,
} from "@plumb/schemas";
import { classifyFile } from "./classify-file.js";
import { parseDiff } from "./parse-diff.js";
import { analyzeSource } from "./ts-analyzer.js";

/**
 * Detect changed/added exported functions in a PR diff.
 *
 * @param diffText - Unified diff string (git diff output)
 * @param headSources - Map of file paths to their head-revision source code.
 *                      Only files present in the diff need to be included.
 * @returns Deterministic ChangeDetectionResult with sorted targets and skipped files.
 */
export function detectChanges(diffText: string, headSources: SourceFileMap): ChangeDetectionResult {
	const diffFiles = parseDiff(diffText);
	const targets: AnalysisTarget[] = [];
	const skipped: SkippedFile[] = [];

	for (const diffFile of diffFiles) {
		const { filePath } = diffFile;

		// Classify the file
		const classification = classifyFile(filePath);
		if (!classification.analyzable) {
			skipped.push({ filePath, reason: classification.reason });
			continue;
		}

		// Get the head source code
		const sourceCode = headSources[filePath];
		if (sourceCode === undefined) {
			// Source not provided — might be deleted or binary
			skipped.push({ filePath, reason: "non_ts_js_file" });
			continue;
		}

		// Analyze the source to find exported functions
		const { exports: exportedFunctions, hasSyntaxError } = analyzeSource(sourceCode, filePath);

		if (hasSyntaxError && exportedFunctions.length === 0) {
			skipped.push({ filePath, reason: "syntax_error" });
			continue;
		}

		// Find which exported functions overlap with changed lines
		const changedExports = findChangedExports(
			exportedFunctions,
			diffFile.changedLines,
			diffFile.isNew,
		);

		if (changedExports.length === 0) {
			skipped.push({ filePath, reason: "no_exported_functions_changed" });
			continue;
		}

		// Build targets
		for (const exp of changedExports) {
			targets.push({
				filePath,
				functionName: exp.name,
				signature: exp.signature,
				kind: exp.kind,
				exportType: exp.exportType,
			});
		}
	}

	// Sort deterministically: by file path, then by function name
	targets.sort((a, b) => {
		const fileCompare = a.filePath.localeCompare(b.filePath);
		if (fileCompare !== 0) return fileCompare;
		return a.functionName.localeCompare(b.functionName);
	});

	skipped.sort((a, b) => a.filePath.localeCompare(b.filePath));

	return {
		targets,
		skipped,
		analyzable: targets.length > 0,
	};
}

/**
 * Given the exported functions in a file and the set of changed lines,
 * determine which exports were affected by the diff.
 */
function findChangedExports(
	exportedFunctions: Array<{
		name: string;
		signature: string;
		kind: "function" | "method";
		exportType: "named" | "default";
		startLine: number;
		endLine: number;
	}>,
	changedLines: Set<number>,
	isNewFile: boolean,
): typeof exportedFunctions {
	if (isNewFile) {
		// All exports in a new file are considered changed
		return exportedFunctions;
	}

	return exportedFunctions.filter((fn) => {
		// Check if any changed line falls within this function's range
		for (let line = fn.startLine; line <= fn.endLine; line++) {
			if (changedLines.has(line)) {
				return true;
			}
		}
		return false;
	});
}
