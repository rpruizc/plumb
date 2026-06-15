import { z } from "zod";

export const webhookPayloadSchema = z.object({
	action: z.enum(["opened", "synchronize", "reopened"]),
	number: z.number().int().positive(),
	pull_request: z.object({
		head: z.object({
			sha: z.string().min(7),
			ref: z.string(),
		}),
		base: z.object({
			sha: z.string().min(7),
			ref: z.string(),
		}),
	}),
	repository: z.object({
		id: z.number().int().positive(),
		full_name: z.string(),
		owner: z.object({
			login: z.string(),
		}),
		name: z.string(),
	}),
	installation: z
		.object({
			id: z.number().int().positive(),
		})
		.optional(),
});

export type WebhookPayload = z.infer<typeof webhookPayloadSchema>;
