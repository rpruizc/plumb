import { type EnvConfig, envConfigSchema } from "@plumb/schemas";

let cached: EnvConfig | undefined;

export function loadConfig(env: Record<string, string | undefined> = process.env): EnvConfig {
	if (cached) return cached;
	const result = envConfigSchema.safeParse(env);
	if (!result.success) {
		const formatted = result.error.flatten().fieldErrors;
		throw new Error(`Invalid configuration:\n${JSON.stringify(formatted, null, 2)}`);
	}
	cached = result.data;
	return cached;
}

export function resetConfig(): void {
	cached = undefined;
}
