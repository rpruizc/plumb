/**
 * Drizzle ORM schema for Plumb's persistence layer.
 *
 * Tables:
 * - repos: GitHub App installation + per-repo config
 * - runs: per-PR analysis execution records
 * - reported_changes: each surfaced behavioral cluster
 * - labels: Intended/Regression reviewer decisions (keyed by change_identity)
 */

import {
	pgTable,
	serial,
	integer,
	text,
	real,
	jsonb,
	timestamp,
	unique,
} from "drizzle-orm/pg-core";

/**
 * repos: installation + config
 */
export const repos = pgTable("repos", {
	id: serial("id").primaryKey(),
	githubId: integer("github_id").unique().notNull(),
	fullName: text("full_name").notNull(),
	installationId: integer("installation_id").notNull(),
	config: jsonb("config").$type<{
		mode: "comment" | "block";
		confidenceThreshold: number;
	}>().notNull(),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * runs: per-PR analysis record
 */
export const runs = pgTable("runs", {
	id: serial("id").primaryKey(),
	repoId: integer("repo_id").references(() => repos.id).notNull(),
	prNumber: integer("pr_number").notNull(),
	headSha: text("head_sha").notNull(),
	seed: integer("seed").notNull(),
	status: text("status", {
		enum: ["pending", "complete", "partial", "failed"],
	}).notNull(),
	analyzableCount: integer("analyzable_count").notNull(),
	skippedCount: integer("skipped_count").notNull(),
	llmCost: jsonb("llm_cost").$type<{
		inputTokens: number;
		outputTokens: number;
		totalCostUsd: number;
	}>(),
	durationMs: integer("duration_ms"),
	createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * reported_changes: each surfaced cluster
 */
export const reportedChanges = pgTable("reported_changes", {
	id: serial("id").primaryKey(),
	runId: integer("run_id").references(() => runs.id).notNull(),
	changeIdentity: text("change_identity").notNull(),
	functionName: text("function_name").notNull(),
	diffKind: text("diff_kind").notNull(),
	summary: text("summary").notNull(),
	minimalInput: jsonb("minimal_input"),
	baseResult: jsonb("base_result"),
	headResult: jsonb("head_result"),
	confidence: real("confidence").notNull(),
	inputCount: integer("input_count").notNull(),
});

/**
 * labels: Intended/Regression decisions
 * Keyed by (repoId, changeIdentity) — not tied to a specific run
 */
export const labels = pgTable(
	"labels",
	{
		id: serial("id").primaryKey(),
		repoId: integer("repo_id").references(() => repos.id).notNull(),
		changeIdentity: text("change_identity").notNull(),
		label: text("label", {
			enum: ["intended", "regression"],
		}).notNull(),
		labeledBy: text("labeled_by").notNull(),
		labeledAt: timestamp("labeled_at", { withTimezone: true }).defaultNow().notNull(),
	},
	(table) => ({
		uniqueRepoChange: unique("labels_repo_change_unique").on(
			table.repoId,
			table.changeIdentity,
		),
	}),
);
