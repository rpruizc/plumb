/**
 * Unified diff parser.
 * Extracts changed file paths and the line ranges that were modified in each file.
 * Pure function — no IO.
 */

export interface DiffHunk {
	/** 1-based start line in the new (head) file */
	newStart: number;
	/** Number of lines in the new file covered by this hunk */
	newCount: number;
}

export interface ParsedDiffFile {
	/** Path of the file (relative, as it appears in the diff) */
	filePath: string;
	/** Whether this is a new file (all lines are additions) */
	isNew: boolean;
	/** Hunks describing changed regions in the head version */
	hunks: DiffHunk[];
	/** Set of 1-based line numbers in the head file that were added or modified */
	changedLines: Set<number>;
}

/**
 * Parse a unified diff string into structured file entries.
 * Handles standard git diff format (`diff --git a/... b/...`).
 */
export function parseDiff(diffText: string): ParsedDiffFile[] {
	const files: ParsedDiffFile[] = [];
	const lines = diffText.split("\n");

	let currentFile: ParsedDiffFile | null = null;
	let newLineCounter = 0;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!;

		// Detect new file header
		if (line.startsWith("diff --git")) {
			if (currentFile) {
				files.push(currentFile);
			}
			// Extract the b/ path
			const match = line.match(/diff --git a\/.+ b\/(.+)/);
			const filePath = match?.[1] ?? "";
			currentFile = {
				filePath,
				isNew: false,
				hunks: [],
				changedLines: new Set(),
			};
			continue;
		}

		if (!currentFile) continue;

		// Detect new file mode
		if (line.startsWith("new file mode")) {
			currentFile.isNew = true;
			continue;
		}

		// Parse hunk header: @@ -oldStart,oldCount +newStart,newCount @@
		const hunkMatch = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/);
		if (hunkMatch) {
			const newStart = Number.parseInt(hunkMatch[1]!, 10);
			const newCount = hunkMatch[2] !== undefined ? Number.parseInt(hunkMatch[2], 10) : 1;
			currentFile.hunks.push({ newStart, newCount });
			newLineCounter = newStart;
			continue;
		}

		// Skip file metadata lines
		if (line.startsWith("---") || line.startsWith("+++") || line.startsWith("index ")) {
			continue;
		}

		// Process diff content lines
		if (line.startsWith("+")) {
			// Added line in the new file
			currentFile.changedLines.add(newLineCounter);
			newLineCounter++;
		} else if (line.startsWith("-")) {
			// Removed line — doesn't advance new file counter,
			// but marks the current position in the new file as affected.
			// This ensures that deletions within a function still flag it as changed.
			// We mark the line that will follow the deletion (or the line before it).
			currentFile.changedLines.add(newLineCounter);
		} else if (line.startsWith(" ") || line === "") {
			// Context line — advance new file counter
			newLineCounter++;
		}
	}

	if (currentFile) {
		files.push(currentFile);
	}

	return files;
}
