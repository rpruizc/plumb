import Anthropic from "@anthropic-ai/sdk";
import type {
	ClusterData,
	LLMPort,
	ClusterSummaryInput,
	LLMSummaryResult,
	ExecutionRecordResult,
} from "@plumb/core";

export class LLMAdapter implements LLMPort {
	private anthropic: Anthropic;

	constructor(apiKey?: string) {
		this.anthropic = new Anthropic({
			apiKey: apiKey ?? process.env.ANTHROPIC_API_KEY,
		});
	}

	async generateEdgeCases(_signature: string, _existingInputs: unknown[]): Promise<unknown[]> {
		// Edge case generation not yet implemented
		return [];
	}

	async summarizeCluster(cluster: ClusterData): Promise<string> {
		// Legacy interface - convert to new interface
		const input: ClusterSummaryInput = {
			functionName: cluster.functionName,
			diffKind: "value_changed", // default for legacy interface
			minimalInput: cluster.minimalInput,
			baseResult: this.normalizeResult(cluster.baseResult),
			headResult: this.normalizeResult(cluster.headResult),
			inputCount: 1,
		};
		const result = await this.summarizeClusterWithTokens(input);
		return result.summary;
	}

	async summarizeClusterWithTokens(cluster: ClusterSummaryInput): Promise<LLMSummaryResult> {
		const prompt = this.buildSummaryPrompt(cluster);

		try {
			const response = await this.anthropic.messages.create({
				model: "claude-sonnet-4-20250514",
				max_tokens: 200,
				temperature: 0,
				messages: [
					{
						role: "user",
						content: prompt,
					},
				],
			});

			const summary = response.content[0]?.type === "text" ? response.content[0].text.trim() : "";

			return {
				summary: summary || this.fallbackSummary(cluster),
				inputTokens: response.usage.input_tokens,
				outputTokens: response.usage.output_tokens,
			};
		} catch (error) {
			// On error, return fallback with zero tokens
			return {
				summary: this.fallbackSummary(cluster),
				inputTokens: 0,
				outputTokens: 0,
			};
		}
	}

	private buildSummaryPrompt(cluster: ClusterSummaryInput): string {
		const { functionName, diffKind, minimalInput, baseResult, headResult, inputCount } = cluster;

		const inputStr = this.formatValue(minimalInput);
		const baseStr = this.formatResult(baseResult);
		const headStr = this.formatResult(headResult);

		return `You are analyzing a behavioral change in a function. Write a single concise sentence (max 100 words) that clearly describes what changed.

Function: ${functionName}
Diff kind: ${diffKind}
Minimal input: ${inputStr}
Base behavior: ${baseStr}
Head behavior: ${headStr}
Number of inputs triggering this: ${inputCount}

Write ONLY the description sentence. Be specific about the condition and the behavioral change. Do not add explanations or metadata.`;
	}

	private fallbackSummary(cluster: ClusterSummaryInput): string {
		const { functionName, diffKind, minimalInput, baseResult, headResult } = cluster;

		const inputStr = this.formatValue(minimalInput);
		const baseStr = this.formatResult(baseResult);
		const headStr = this.formatResult(headResult);

		switch (diffKind) {
			case "started_throwing":
				return `When called with ${inputStr}, ${functionName} now throws ${headResult.error?.type ?? "an error"} instead of returning ${baseStr}`;
			case "stopped_throwing":
				return `When called with ${inputStr}, ${functionName} no longer throws ${baseResult.error?.type ?? "an error"} and returns ${headStr}`;
			case "error_changed":
				return `When called with ${inputStr}, ${functionName} now throws ${headResult.error?.type ?? "an error"} instead of ${baseResult.error?.type ?? "a different error"}`;
			case "timeout_changed":
				if (headResult.status === "timeout") {
					return `When called with ${inputStr}, ${functionName} now times out instead of returning ${baseStr}`;
				}
				return `When called with ${inputStr}, ${functionName} no longer times out and returns ${headStr}`;
			case "value_changed":
				return `When called with ${inputStr}, ${functionName} now returns ${headStr} instead of ${baseStr}`;
			default:
				return `When called with ${inputStr}, ${functionName} behavior changed: ${baseStr} → ${headStr}`;
		}
	}

	private formatValue(value: unknown): string {
		if (value === null) return "null";
		if (value === undefined) return "undefined";

		const str = JSON.stringify(value);
		if (str.length > 60) {
			return `${str.slice(0, 57)}...`;
		}
		return str;
	}

	private formatResult(result: unknown): string {
		if (!result || typeof result !== "object") {
			return this.formatValue(result);
		}

		const res = result as { status?: string; returnValue?: unknown; error?: { type?: string; message?: string } };

		switch (res.status) {
			case "success":
				return this.formatValue(res.returnValue);
			case "error":
				return `${res.error?.type ?? "Error"}: ${res.error?.message ?? "unknown"}`;
			case "timeout":
				return "timeout";
			default:
				return this.formatValue(result);
		}
	}

	private normalizeResult(result: unknown): ExecutionRecordResult {
		if (!result || typeof result !== "object") {
			return { status: "success", returnValue: result };
		}

		const res = result as { status?: string; returnValue?: unknown; error?: { type?: string; message?: string } };
		const status = (res.status === "error" || res.status === "timeout") ? res.status : "success";

		const normalized: ExecutionRecordResult = {
			status,
		};

		if (status === "success" || res.returnValue !== undefined) {
			normalized.returnValue = res.returnValue;
		}

		if (res.error && res.error.type) {
			normalized.error = {
				type: res.error.type,
				message: res.error.message ?? "unknown",
			};
		}

		return normalized;
	}
}
