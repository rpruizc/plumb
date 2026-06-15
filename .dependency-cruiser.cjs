/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
	forbidden: [
		{
			name: "no-io-in-core",
			comment: "packages/core must not import IO-performing packages",
			severity: "error",
			from: { path: "^packages/core" },
			to: {
				path: [
					"^packages/(github|llm|store|sandbox|config|observability)",
					"^node_modules/(octokit|@octokit|bullmq|ioredis|drizzle-orm|postgres|pino|@anthropic-ai)",
				],
			},
		},
		{
			name: "no-circular",
			comment: "No circular dependencies between packages",
			severity: "error",
			from: { path: "^(packages|apps)" },
			to: { circular: true },
		},
	],
	options: {
		doNotFollow: { path: "node_modules" },
		tsPreCompilationDeps: true,
		tsConfig: { fileName: "tsconfig.base.json" },
	},
};
