import { loadConfig } from "@plumb/config";
import { verifyWebhookSignature } from "@plumb/github";
import { createLogger } from "@plumb/observability";
import { webhookPayloadSchema } from "@plumb/schemas";
import { Queue } from "bullmq";
import Fastify from "fastify";

const config = loadConfig();
const logger = createLogger("server", config.LOG_LEVEL);

const app = Fastify({ logger: false });

const analysisQueue = new Queue("analysis", {
	connection: { url: config.REDIS_URL },
});

app.post("/webhooks/github", {
	config: { rawBody: true },
	handler: async (request, reply) => {
		const signature = request.headers["x-hub-signature-256"] as string | undefined;
		const rawBody = typeof request.body === "string" ? request.body : JSON.stringify(request.body);

		if (!verifyWebhookSignature(rawBody, signature, config.GITHUB_WEBHOOK_SECRET)) {
			logger.warn("Invalid webhook signature");
			return reply.status(401).send({ error: "Invalid signature" });
		}

		const event = request.headers["x-github-event"];
		if (event !== "pull_request") {
			return reply.status(200).send({ status: "ignored" });
		}

		const parsed = webhookPayloadSchema.safeParse(request.body);
		if (!parsed.success) {
			logger.warn({ errors: parsed.error.flatten() }, "Invalid webhook payload");
			return reply.status(400).send({ error: "Invalid payload" });
		}

		const payload = parsed.data;
		const jobId = `${payload.repository.id}-${payload.pull_request.head.sha}`;

		await analysisQueue.add(
			"analyze-pr",
			{
				repoFullName: payload.repository.full_name,
				repoId: payload.repository.id,
				prNumber: payload.number,
				headSha: payload.pull_request.head.sha,
				baseSha: payload.pull_request.base.sha,
				installationId: payload.installation?.id ?? 0,
			},
			{
				jobId,
				attempts: 3,
				backoff: { type: "exponential", delay: 5000 },
			},
		);

		logger.info({ jobId, pr: payload.number }, "Analysis job enqueued");
		return reply.status(202).send({ status: "queued", jobId });
	},
});

app.get("/health", async (_request, reply) => {
	return reply.send({ status: "ok" });
});

async function start() {
	await app.listen({ port: config.PORT, host: "0.0.0.0" });
	logger.info({ port: config.PORT }, "Server started");
}

start().catch((err) => {
	logger.fatal(err, "Failed to start server");
	process.exit(1);
});

export { app };
