export type {
	GithubPort,
	LLMPort,
	StorePort,
	SandboxPort,
	SandboxExecutionRequest,
	SingleExecutionResult,
	DualExecutionRequest,
	DualExecutionResult,
	ClusterData,
	RunData,
	ReportedChangeData,
	RepoData,
} from "./ports.js";
export { filterFlaky, filterFlakyBatch, deepEqual } from "./flake/index.js";
export type {
	ExecutionRecord,
	ExecutionRecordResult,
	FlakeFilterInput,
	FlakeFilterOutput,
	DeterministicEntry,
} from "./flake/index.js";
export {
	detectChanges,
	parseDiff,
	analyzeSource,
	classifyFile,
} from "./change-detection/index.js";
export type {
	ParsedDiffFile,
	DiffHunk,
	ExportedFunction,
	ClassifyResult,
} from "./change-detection/index.js";
export { classifyFunction, classifyTargets } from "./purity/index.js";
export type {
	PurityClassification,
	ClassifiedTarget,
	ClassificationResult,
	ClassificationInput,
} from "./purity/index.js";
export {
	generateInputs,
	parseTypeString,
	buildArbitrary,
	getBoundaryValues,
	validateValue,
	DEFAULT_CONFIG,
} from "./input-gen/index.js";
export type {
	TypeNode,
	ObjectProperty,
	InputGenConfig,
	ParameterInfo,
	FunctionSignature,
	InputGenResult,
	InputGenLLMPort,
} from "./input-gen/index.js";
export {
	computeDiffs,
	computeDiffsFromFlakeOutput,
	deepEqualNaN,
} from "./diff/index.js";
export type {
	DiffEntry,
	DiffKind,
	BehavioralDiff,
} from "./diff/index.js";
export {
	clusterAndMinimize,
	inputComplexity,
} from "./cluster-minimize/index.js";
export type { BehavioralCluster } from "./cluster-minimize/index.js";
export {
	generateReport,
	computeConfidence,
	fallbackSummary,
	renderComment,
} from "./report/index.js";
export type {
	ReportedChange,
	AnalysisReport,
	LLMCost,
	ReportContext,
	ReportLLMPort,
	ClusterSummaryInput,
	LLMSummaryResult,
} from "./report/index.js";
export { computeChangeIdentity } from "./change-identity/index.js";
export type { ChangeIdentityInput } from "./change-identity/index.js";
export { filterNoise } from "./confidence/index.js";
export type {
	NoiseControlInput,
	NoiseControlOutput,
	NoiseControlMetrics,
} from "./confidence/index.js";
