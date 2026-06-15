import { loadConfig } from "@plumb/config";
import { GithubAdapter } from "@plumb/github";
import { LLMAdapter } from "@plumb/llm";
import { createLogger } from "@plumb/observability";
import { SandboxAdapter } from "@plumb/sandbox";
import { type AnalysisJob, analysisJobSchema } from "@plumb/schemas";
import { StoreAdapter } from "@plumb/store";
import { type Job, Worker } from "bullmq";
import { type PipelineContext, computeSeed, runPipeline } from "./pipeline.js";

const config = loadConfig();
const logger = createLogger("worker", config.LOG_LEVEL);

const github = new GithubAdapter({
	appId: config.GITHUB_APP_ID,
	privateKey: config.GITHUB_PRIVATE_KEY,
});

const sandbox = new SandboxAdapter();
const llm = new LLMAdapter();
const store = new StoreAdapter();

async function processJob(job: Job): Promise<void> {
	const parsed = analysisJobSchema.safeParse(job.data);
	if (!parsed.success) {
		logger.error({ jobId: job.id, errors: parsed.error.flatten() }, "Invalid job data");
		throw new Error("Invalid job data");
	}

	const data: AnalysisJob = parsed.data;
	logger.info({ jobId: job.id, pr: data.prNumber, sha: data.headSha }, "Processing analysis job");

	await github.upsertComment(data, "⏳ **Plumb** is analyzing this PR for behavioral changes…");
	await job.updateProgress(10);

	// Compute deterministic seed from job
	const seed = computeSeed(data);

	// Load repo config from store (fallback to defaults)
	const repo = await store.getRepo(data.repoId);
	const pipelineConfig = repo?.config ?? { mode: "comment" as const, confidenceThreshold: 0.5 };

	const ctx: PipelineContext = {
		job: data,
		seed,
		github,
		sandbox,
		llm,
		store,
		config: pipelineConfig,
	};

	const result = await runPipeline(ctx);

	await job.updateProgress(100);
	logger.info(
		{
			jobId: job.id,
			pr: data.prNumber,
			status: result.status,
			analyzable: result.analyzableCount,
			skipped: result.skippedCount,
			found: result.changesFound,
			surfaced: result.changesSurfaced,
			durationMs: result.durationMs,
			llmCost: result.llmCost,
		},
		"Analysis job complete",
	);
}

const worker = new Worker("analysis", processJob, {
	connection: { url: config.REDIS_URL },
	concurrency: 2,
	removeOnComplete: { count: 100 },
	removeOnFail: { count: 500 },
});

worker.on("failed", (job, error) => {
	logger.error({ jobId: job?.id, error: error.message }, "Job failed");
});

worker.on("completed", (job) => {
	logger.info({ jobId: job.id }, "Job completed");
});

logger.info("Worker started, listening for analysis jobs");

process.on("SIGTERM", async () => {
	logger.info("SIGTERM received, shutting down worker");
	await worker.close();
	process.exit(0);
});
