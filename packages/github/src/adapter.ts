import { createAppAuth } from "@octokit/auth-app";
import type { GithubPort } from "@plumb/core/ports";
import type { AnalysisJob } from "@plumb/schemas";
import { Octokit } from "octokit";

const COMMENT_MARKER = "<!-- plumb-analysis -->";
const CHECK_NAME = "plumb/behavioral-analysis";

export class GithubAdapter implements GithubPort {
	private appId: string;
	private privateKey: string;

	constructor(opts: { appId: string; privateKey: string }) {
		this.appId = opts.appId;
		this.privateKey = opts.privateKey;
	}

	private getOctokit(installationId: number): Octokit {
		return new Octokit({
			authStrategy: createAppAuth,
			auth: {
				appId: this.appId,
				privateKey: this.privateKey,
				installationId,
			},
		});
	}

	async getDiff(job: AnalysisJob): Promise<string> {
		const octokit = this.getOctokit(job.installationId);
		const [owner, repo] = job.repoFullName.split("/") as [string, string];
		const response = await octokit.rest.pulls.get({
			owner,
			repo,
			pull_number: job.prNumber,
			mediaType: { format: "diff" },
		});
		return response.data as unknown as string;
	}

	async getFileContent(job: AnalysisJob, filePath: string, ref: string): Promise<string | null> {
		const octokit = this.getOctokit(job.installationId);
		const [owner, repo] = job.repoFullName.split("/") as [string, string];

		try {
			const response = await octokit.rest.repos.getContent({
				owner,
				repo,
				path: filePath,
				ref,
			});

			const data = response.data;
			if (Array.isArray(data) || data.type !== "file") {
				return null;
			}
			if (data.encoding !== "base64" || typeof data.content !== "string") {
				return null;
			}

			return Buffer.from(data.content, "base64").toString("utf8");
		} catch (error) {
			if (isNotFoundError(error)) {
				return null;
			}
			throw error;
		}
	}

	async upsertComment(job: AnalysisJob, body: string): Promise<void> {
		const octokit = this.getOctokit(job.installationId);
		const [owner, repo] = job.repoFullName.split("/") as [string, string];
		const markedBody = `${COMMENT_MARKER}\n${body}`;

		const existingComment = await this.findPlumbComment(octokit, owner, repo, job.prNumber);

		if (existingComment) {
			await octokit.rest.issues.updateComment({
				owner,
				repo,
				comment_id: existingComment.id,
				body: markedBody,
			});
		} else {
			await octokit.rest.issues.createComment({
				owner,
				repo,
				issue_number: job.prNumber,
				body: markedBody,
			});
		}
	}

	async setCheckStatus(
		job: AnalysisJob,
		conclusion: "success" | "failure",
		summary: string,
	): Promise<void> {
		const octokit = this.getOctokit(job.installationId);
		const [owner, repo] = job.repoFullName.split("/") as [string, string];

		await octokit.rest.checks.create({
			owner,
			repo,
			name: CHECK_NAME,
			head_sha: job.headSha,
			status: "completed",
			conclusion,
			output: {
				title: conclusion === "success" ? "No regressions" : "Regression detected",
				summary,
			},
		});
	}

	private async findPlumbComment(
		octokit: Octokit,
		owner: string,
		repo: string,
		prNumber: number,
	): Promise<{ id: number } | undefined> {
		const comments = await octokit.rest.issues.listComments({
			owner,
			repo,
			issue_number: prNumber,
			per_page: 100,
		});

		return comments.data.find((c) => c.body?.startsWith(COMMENT_MARKER));
	}
}

function isNotFoundError(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"status" in error &&
		(error as { status?: unknown }).status === 404
	);
}
