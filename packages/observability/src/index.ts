import pino from "pino";

export function createLogger(name: string, level = "info") {
	return pino({
		name,
		level,
		redact: {
			paths: ["*.token", "*.secret", "*.privateKey", "*.password", "*.authorization"],
			censor: "[REDACTED]",
		},
	});
}

export type Logger = ReturnType<typeof createLogger>;
