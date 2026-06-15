import { z } from "zod";

export const analysisJobSchema = z.object({
	repoFullName: z.string(),
	repoId: z.number().int().positive(),
	prNumber: z.number().int().positive(),
	headSha: z.string().min(7),
	baseSha: z.string().min(7),
	installationId: z.number().int().positive(),
});

export type AnalysisJob = z.infer<typeof analysisJobSchema>;
