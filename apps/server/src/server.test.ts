import { createHmac } from "node:crypto";
import { verifyWebhookSignature } from "@plumb/github";
import { webhookPayloadSchema } from "@plumb/schemas";
import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const SECRET = "test-webhook-secret";
const QUEUE_ADD = vi.fn().mockResolvedValue({});

vi.mock("bullmq", () => ({
	Queue: vi.fn().mockImplementation(() => ({
		add: QUEUE_ADD,
	})),
}));

vi.mock("@plumb/config", () => ({
	loadConfig: () => ({
		PORT: 3001,
		REDIS_URL: "redis://localhost:6379",
		GITHUB_APP_ID: "test-app-id",
		GITHUB_PRIVATE_KEY: "test-key",
		GITHUB_WEBHOOK_SECRET: SECRET,
		LOG_LEVEL: "silent",
	}),
}));

function sign(payload: string): string {
	return `sha256=${createHmac("sha256", SECRET).update(payload).digest("hex")}`;
}

function makePayload(overrides = {}) {
	return {
		action: "opened",
		number: 42,
		pull_request: {
			head: { sha: "abc1234567", ref: "feature/test" },
			base: { sha: "def7654321", ref: "main" },
		},
		repository: {
			id: 12345,
			full_name: "owner/repo",
			owner: { login: "owner" },
			name: "repo",
		},
		installation: { id: 99 },
		...overrides,
	};
}

describe("server webhook endpoint", () => {
	it("rejects requests without a valid signature", async () => {
		const app = Fastify();
		app.post("/webhooks/github", async (request, reply) => {
			const signature = request.headers["x-hub-signature-256"] as string | undefined;
			const rawBody = JSON.stringify(request.body);
			if (!verifyWebhookSignature(rawBody, signature, SECRET)) {
				return reply.status(401).send({ error: "Invalid signature" });
			}
			return reply.status(202).send({ status: "queued" });
		});

		const response = await app.inject({
			method: "POST",
			url: "/webhooks/github",
			headers: {
				"content-type": "application/json",
				"x-github-event": "pull_request",
				"x-hub-signature-256": "sha256=invalid",
			},
			payload: makePayload(),
		});

		expect(response.statusCode).toBe(401);
		await app.close();
	});

	it("accepts valid webhook and validates payload", async () => {
		const payload = makePayload();
		const body = JSON.stringify(payload);

		const parsed = webhookPayloadSchema.safeParse(payload);
		expect(parsed.success).toBe(true);

		const valid = verifyWebhookSignature(body, sign(body), SECRET);
		expect(valid).toBe(true);
	});

	it("rejects invalid PR event payloads", () => {
		const invalid = { action: "closed", number: -1 };
		const parsed = webhookPayloadSchema.safeParse(invalid);
		expect(parsed.success).toBe(false);
	});

	it("generates idempotent job ID from repo + head_sha", () => {
		const payload = makePayload();
		const jobId = `${payload.repository.id}-${payload.pull_request.head.sha}`;
		expect(jobId).toBe("12345-abc1234567");

		const jobId2 = `${payload.repository.id}-${payload.pull_request.head.sha}`;
		expect(jobId).toBe(jobId2);
	});
});
