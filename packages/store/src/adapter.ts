/**
 * Store adapter implementing StorePort.
 *
 * Provides an in-memory implementation for testing and local development.
 * The real Postgres wiring (via Drizzle) comes in P0-12/13.
 *
 * The Drizzle schema in schema.ts defines the production table structure.
 */

import type { RepoData, ReportedChangeData, RunData, StorePort } from "@plumb/core/ports";
import { redactInput } from "./redact.js";

interface StoredRun extends RunData {
	id: number;
}

interface StoredChange extends ReportedChangeData {
	id: number;
	runId: number;
	minimalInput: unknown; // redacted version
}

interface StoredLabel {
	id: number;
	repoId: number;
	changeIdentity: string;
	label: string;
	labeledBy: string;
	labeledAt: Date;
}

interface StoredRepo extends RepoData {
	createdAt: Date;
}

export class StoreAdapter implements StorePort {
	// In-memory storage
	private _runs: StoredRun[] = [];
	private _changes: StoredChange[] = [];
	private _labels: StoredLabel[] = [];
	private _repos: StoredRepo[] = [];
	private _nextRunId = 1;
	private _nextChangeId = 1;
	private _nextLabelId = 1;

	/**
	 * Retrieve labels for a set of change identities within a repo.
	 * Returns a Map from changeIdentity → label ("intended" | "regression").
	 */
	async getLabels(repoId: number, changeIdentities: string[]): Promise<Map<string, string>> {
		const result = new Map<string, string>();
		for (const identity of changeIdentities) {
			const stored = this._labels.find(
				(l) => l.repoId === repoId && l.changeIdentity === identity,
			);
			if (stored) {
				result.set(identity, stored.label);
			}
		}
		return result;
	}

	/**
	 * Persist an analysis run record. Returns the generated run ID.
	 */
	async persistRun(run: RunData): Promise<number> {
		const id = this._nextRunId++;
		this._runs.push({ ...run, id });
		return id;
	}

	/**
	 * Persist reported changes for a run.
	 * Applies input redaction before storage (hashes strings > 100 chars).
	 */
	async persistChanges(runId: number, changes: ReportedChangeData[]): Promise<void> {
		for (const change of changes) {
			const id = this._nextChangeId++;
			this._changes.push({
				...change,
				id,
				runId,
				minimalInput: redactInput(change.minimalInput),
			});
		}
	}

	/**
	 * Set a label (Intended/Regression) for a change identity within a repo.
	 * Upserts: if a label already exists for this (repoId, changeIdentity), it is replaced.
	 */
	async setLabel(
		repoId: number,
		changeIdentity: string,
		label: string,
		labeledBy: string,
	): Promise<void> {
		const existingIdx = this._labels.findIndex(
			(l) => l.repoId === repoId && l.changeIdentity === changeIdentity,
		);

		const entry: StoredLabel = {
			id: this._nextLabelId++,
			repoId,
			changeIdentity,
			label,
			labeledBy,
			labeledAt: new Date(),
		};

		if (existingIdx >= 0) {
			this._labels[existingIdx] = entry;
		} else {
			this._labels.push(entry);
		}
	}

	/**
	 * Get repo by GitHub ID. Returns null if not found.
	 */
	async getRepo(githubId: number): Promise<RepoData | null> {
		const repo = this._repos.find((r) => r.githubId === githubId);
		if (!repo) return null;
		return {
			id: repo.id,
			githubId: repo.githubId,
			fullName: repo.fullName,
			installationId: repo.installationId,
			config: repo.config,
		};
	}

	// --- Test helpers (not part of StorePort interface) ---

	/**
	 * Add a repo to the in-memory store (for testing).
	 */
	addRepo(repo: Omit<StoredRepo, "createdAt">): void {
		this._repos.push({ ...repo, createdAt: new Date() });
	}

	/**
	 * Get all stored runs (for test assertions).
	 */
	getRuns(): StoredRun[] {
		return [...this._runs];
	}

	/**
	 * Get all stored changes (for test assertions).
	 */
	getChanges(): StoredChange[] {
		return [...this._changes];
	}

	/**
	 * Get all stored labels (for test assertions).
	 */
	getLabels_all(): StoredLabel[] {
		return [...this._labels];
	}
}

