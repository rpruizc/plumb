import { z } from "zod";

/** Kind of export target */
export const targetKindSchema = z.enum(["function", "method"]);
export type TargetKind = z.infer<typeof targetKindSchema>;

/** Type of export */
export const exportTypeSchema = z.enum(["named", "default"]);
export type ExportType = z.infer<typeof exportTypeSchema>;

/** A single analyzable target: a changed/added exported function or method */
export const analysisTargetSchema = z.object({
	filePath: z.string().min(1),
	functionName: z.string().min(1),
	signature: z.string().min(1),
	kind: targetKindSchema,
	exportType: exportTypeSchema,
});
export type AnalysisTarget = z.infer<typeof analysisTargetSchema>;

/** Reason a file/change was skipped */
export const skipReasonSchema = z.enum([
	"config_file",
	"markdown_file",
	"generated_file",
	"ui_component",
	"non_ts_js_file",
	"no_exported_functions_changed",
	"syntax_error",
]);
export type SkipReason = z.infer<typeof skipReasonSchema>;

/** A skipped file entry */
export const skippedFileSchema = z.object({
	filePath: z.string().min(1),
	reason: skipReasonSchema,
});
export type SkippedFile = z.infer<typeof skippedFileSchema>;

/** The complete result of change detection */
export const changeDetectionResultSchema = z.object({
	targets: z.array(analysisTargetSchema),
	skipped: z.array(skippedFileSchema),
	analyzable: z.boolean(),
});
export type ChangeDetectionResult = z.infer<typeof changeDetectionResultSchema>;

/** Input to the change detection module: source files keyed by path */
export const sourceFileMapSchema = z.record(z.string(), z.string());
export type SourceFileMap = z.infer<typeof sourceFileMapSchema>;
