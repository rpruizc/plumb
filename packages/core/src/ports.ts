import type {
	AnalysisJob,
	DualExecutionRequest,
	DualExecutionResult,
	SandboxExecutionRequest,
	SingleExecutionResult,
	SourceFileMap,
} from "@plumb/schemas";

export interface GithubPort {
	getDiff(job: AnalysisJob): Promise<string>;
	getFileContent?(job: AnalysisJob, filePath: string, ref: string): Promise<string | null>;
	upsertComment(job: AnalysisJob, body: string): Promise<void>;
}

export type GithubSourceFileMap = SourceFileMap;

export interface LLMPort {
	generateEdgeCases(signature: string, existingInputs: unknown[]): Promise<unknown[]>;
	summarizeCluster(cluster: ClusterData): Promise<string>;
}

export interface StorePort {
	getLabels(repoId: number, changeIdentities: string[]): Promise<Map<string, string>>;
	persistRun(run: RunData): Promise<number>;
	persistChanges(runId: number, changes: ReportedChangeData[]): Promise<void>;
	setLabel(repoId: number, changeIdentity: string, label: string, labeledBy: string): Promise<void>;
	getRepo(githubId: number): Promise<RepoData | null>;
}

export interface SandboxPort {
	/**
	 * Execute a single function against a set of inputs in an isolated sandbox.
	 * Only analyzable (pure) targets should be passed to this method.
	 */
	execute(params: SandboxExecutionRequest): Promise<SingleExecutionResult[]>;

	/**
	 * Execute base and head versions of a function against identical inputs,
	 * returning results for both to enable behavioral comparison.
	 */
	executeDual(params: DualExecutionRequest): Promise<DualExecutionResult>;
}

export interface ClusterData {
	functionName: string;
	minimalInput: unknown;
	baseResult: unknown;
	headResult: unknown;
}

export interface RunData {
	repoId: number;
	prNumber: number;
	headSha: string;
	seed: number;
	status: string;
	analyzableCount: number;
	skippedCount: number;
}

export interface ReportedChangeData {
	changeIdentity: string;
	functionName: string;
	diffKind: string;
	summary: string;
	minimalInput: unknown;
	baseResult: unknown;
	headResult: unknown;
	confidence: number;
	inputCount: number;
}

export interface RepoData {
	id: number;
	githubId: number;
	fullName: string;
	installationId: number;
	config: {
		mode: "comment" | "block";
		confidenceThreshold: number;
	};
}

// Legacy types kept for backward compatibility during migration
export interface SandboxParams {
	repoFullName: string;
	baseSha: string;
	headSha: string;
	functionName: string;
	inputs: unknown[];
}

export interface SandboxResult {
	baseResults: unknown[];
	headResults: unknown[];
}

// Re-export schema types for convenience
export type {
	SandboxExecutionRequest,
	SingleExecutionResult,
	DualExecutionRequest,
	DualExecutionResult,
} from "@plumb/schemas";
