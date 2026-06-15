import { z } from "zod";

const executionStatusSchema = z.enum(["success", "error", "timeout", "skipped"]);

export type ExecutionStatus = z.infer<typeof executionStatusSchema>;

export const executionResultSchema = z.object({
	status: executionStatusSchema,
	returnValue: z.unknown().optional(),
	error: z
		.object({
			type: z.string(),
			message: z.string(),
		})
		.optional(),
	durationMs: z.number().nonnegative(),
});

export type ExecutionResult = z.infer<typeof executionResultSchema>;

// --- P0-05: Sandbox execution schemas ---

export const singleExecutionResultSchema = z.object({
	input: z.unknown(),
	status: executionStatusSchema,
	returnValue: z.unknown().optional(),
	error: z
		.object({
			type: z.string(),
			message: z.string(),
		})
		.optional(),
	durationMs: z.number().nonnegative(),
});

export type SingleExecutionResult = z.infer<typeof singleExecutionResultSchema>;

export const sandboxExecutionRequestSchema = z.object({
	functionCode: z.string(),
	functionName: z.string(),
	inputs: z.array(z.unknown()),
	timeoutMs: z.number().int().positive().optional(),
	memoryLimitMb: z.number().int().positive().optional(),
});

export type SandboxExecutionRequest = z.infer<typeof sandboxExecutionRequestSchema>;

export const dualExecutionRequestSchema = z.object({
	baseFunctionCode: z.string(),
	headFunctionCode: z.string(),
	functionName: z.string(),
	inputs: z.array(z.unknown()),
	timeoutMs: z.number().int().positive().optional(),
	memoryLimitMb: z.number().int().positive().optional(),
});

export type DualExecutionRequest = z.infer<typeof dualExecutionRequestSchema>;

export const dualExecutionResultSchema = z.object({
	functionName: z.string(),
	baseResults: z.array(singleExecutionResultSchema),
	headResults: z.array(singleExecutionResultSchema),
});

export type DualExecutionResult = z.infer<typeof dualExecutionResultSchema>;
