/**
 * Types for the purity / analyzability classifier.
 *
 * Classifies function targets as pure, nondeterministic, or effectful
 * based on static AST analysis. Only pure/nondeterministic targets
 * proceed to sandbox execution.
 */

/** Classification of a function's purity */
export type PurityClassification = "pure" | "nondeterministic" | "effectful";

/** A single classified target */
export interface ClassifiedTarget {
	functionName: string;
	filePath: string;
	classification: PurityClassification;
	reasons: string[]; // why it was classified this way
}

/** The complete result of classification */
export interface ClassificationResult {
	targets: ClassifiedTarget[];
	analyzableCount: number;
	skippedCount: number;
	analyzableCoveragePercent: number;
}

/**
 * Input to the classifier: a function target with its source code
 * and resolved callees (from change-detection).
 */
export interface ClassificationInput {
	functionName: string;
	filePath: string;
	/** The full source code of the file containing this function */
	sourceCode: string;
	/**
	 * Resolved callees: function names this target calls, mapped to
	 * their source code (for transitive impurity analysis).
	 * Key = callee name, Value = source code of the callee's file.
	 */
	callees?: Record<string, string>;
}
