import { describe, it, expect, beforeEach } from "vitest";
import { StoreAdapter } from "./adapter.js";
import type { ReportedChangeData, RunData } from "@plumb/core/ports";

describe("StoreAdapter", () => {
	let store: StoreAdapter;

	beforeEach(() => {
		store = new StoreAdapter();
	});

	const sampleRun: RunData = {
		repoId: 1,
		prNumber: 42,
		headSha: "abc123",
		seed: 12345,
		status: "complete",
		analyzableCount: 5,
		skippedCount: 2,
	};

	const sampleChanges: ReportedChangeData[] = [
		{
			changeIdentity: "identity-1",
			functionName: "calculateTotal",
			diffKind: "value_changed",
			summary: "Return value differs for negative inputs",
			minimalInput: { amount: -1 },
			baseResult: { type: "value", value: 0 },
			headResult: { type: "value", value: -1 },
			confidence: 0.95,
			inputCount: 3,
		},
		{
			changeIdentity: "identity-2",
			functionName: "applyDiscount",
			diffKind: "started_throwing",
			summary: "Now throws for zero discount",
			minimalInput: { discount: 0 },
			baseResult: { type: "value", value: 100 },
			headResult: { type: "error", error: "Invalid discount" },
			confidence: 0.88,
			inputCount: 1,
		},
	];

	describe("persistRun + getLabels round-trip", () => {
		it("persists a run and returns an ID", async () => {
			const runId = await store.persistRun(sampleRun);
			expect(runId).toBe(1);

			const runs = store.getRuns();
			expect(runs).toHaveLength(1);
			expect(runs[0]!.repoId).toBe(1);
			expect(runs[0]!.prNumber).toBe(42);
			expect(runs[0]!.headSha).toBe("abc123");
		});

		it("auto-increments run IDs", async () => {
			const id1 = await store.persistRun(sampleRun);
			const id2 = await store.persistRun({ ...sampleRun, prNumber: 43 });
			expect(id1).toBe(1);
			expect(id2).toBe(2);
		});
	});

	describe("setLabel + getLabels", () => {
		it("sets and retrieves a label", async () => {
			await store.setLabel(1, "identity-1", "intended", "octocat");

			const labels = await store.getLabels(1, ["identity-1"]);
			expect(labels.size).toBe(1);
			expect(labels.get("identity-1")).toBe("intended");
		});

		it("returns empty map for unknown identities", async () => {
			const labels = await store.getLabels(1, ["nonexistent"]);
			expect(labels.size).toBe(0);
		});

		it("upserts: replaces existing label for same (repoId, changeIdentity)", async () => {
			await store.setLabel(1, "identity-1", "intended", "octocat");
			await store.setLabel(1, "identity-1", "regression", "reviewer2");

			const labels = await store.getLabels(1, ["identity-1"]);
			expect(labels.get("identity-1")).toBe("regression");
		});

		it("scopes labels by repoId", async () => {
			await store.setLabel(1, "identity-1", "intended", "user1");
			await store.setLabel(2, "identity-1", "regression", "user2");

			const labels1 = await store.getLabels(1, ["identity-1"]);
			const labels2 = await store.getLabels(2, ["identity-1"]);

			expect(labels1.get("identity-1")).toBe("intended");
			expect(labels2.get("identity-1")).toBe("regression");
		});
	});

	describe("multiple labels for different identities", () => {
		it("retrieves multiple labels in one call", async () => {
			await store.setLabel(1, "identity-1", "intended", "user1");
			await store.setLabel(1, "identity-2", "regression", "user2");
			await store.setLabel(1, "identity-3", "intended", "user3");

			const labels = await store.getLabels(1, [
				"identity-1",
				"identity-2",
				"identity-3",
				"identity-unknown",
			]);

			expect(labels.size).toBe(3);
			expect(labels.get("identity-1")).toBe("intended");
			expect(labels.get("identity-2")).toBe("regression");
			expect(labels.get("identity-3")).toBe("intended");
			expect(labels.has("identity-unknown")).toBe(false);
		});
	});

	describe("persistChanges", () => {
		it("persists changes for a run", async () => {
			const runId = await store.persistRun(sampleRun);
			await store.persistChanges(runId, sampleChanges);

			const changes = store.getChanges();
			expect(changes).toHaveLength(2);
			expect(changes[0]!.runId).toBe(runId);
			expect(changes[0]!.changeIdentity).toBe("identity-1");
			expect(changes[1]!.changeIdentity).toBe("identity-2");
		});

		it("redacts long strings in minimalInput", async () => {
			const longString = "a".repeat(101);
			const changeWithLongInput: ReportedChangeData[] = [
				{
					changeIdentity: "identity-redact",
					functionName: "fn",
					diffKind: "value_changed",
					summary: "test",
					minimalInput: { name: longString, short: "ok" },
					baseResult: null,
					headResult: null,
					confidence: 0.9,
					inputCount: 1,
				},
			];

			const runId = await store.persistRun(sampleRun);
			await store.persistChanges(runId, changeWithLongInput);

			const changes = store.getChanges();
			const stored = changes[0]!.minimalInput as Record<string, unknown>;
			expect(stored.short).toBe("ok");
			expect(stored.name).toMatch(/^redacted:sha256:[a-f0-9]{64}$/);
		});
	});

	describe("getRepo", () => {
		it("returns null for unknown githubId", async () => {
			const repo = await store.getRepo(999);
			expect(repo).toBeNull();
		});

		it("returns repo data for known githubId", async () => {
			store.addRepo({
				id: 1,
				githubId: 12345,
				fullName: "org/repo",
				installationId: 678,
				config: { mode: "comment", confidenceThreshold: 0.8 },
			});

			const repo = await store.getRepo(12345);
			expect(repo).not.toBeNull();
			expect(repo!.fullName).toBe("org/repo");
			expect(repo!.config.mode).toBe("comment");
			expect(repo!.config.confidenceThreshold).toBe(0.8);
		});
	});
});
