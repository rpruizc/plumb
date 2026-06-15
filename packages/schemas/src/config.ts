import { z } from "zod";

export const envConfigSchema = z.object({
	PORT: z.coerce.number().default(3000),
	REDIS_URL: z.string().default("redis://localhost:6379"),
	DATABASE_URL: z.string().optional(),
	GITHUB_APP_ID: z.string(),
	GITHUB_PRIVATE_KEY: z.string(),
	GITHUB_WEBHOOK_SECRET: z.string(),
	ANTHROPIC_API_KEY: z.string().optional(),
	NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
	LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
});

export type EnvConfig = z.infer<typeof envConfigSchema>;
