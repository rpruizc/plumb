import type { ClusterData, LLMPort } from "@plumb/core/ports";

export class LLMAdapter implements LLMPort {
	async generateEdgeCases(_signature: string, _existingInputs: unknown[]): Promise<unknown[]> {
		return [];
	}

	async summarizeCluster(_cluster: ClusterData): Promise<string> {
		return "Summary not yet implemented";
	}
}
