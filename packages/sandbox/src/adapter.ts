import { spawn } from "node:child_process";
import { mkdtemp, unlink, writeFile } from "node:fs/promises";
import { rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SandboxPort } from "@plumb/core/ports";
import {
	type DualExecutionRequest,
	type DualExecutionResult,
	type SandboxExecutionRequest,
	type SingleExecutionResult,
	dualExecutionRequestSchema,
	sandboxExecutionRequestSchema,
	singleExecutionResultSchema,
} from "@plumb/schemas";
import ts from "typescript";
import { generateHarnessScript } from "./harness-template.js";

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MEMORY_LIMIT_MB = 256;

/**
 * SandboxAdapter executes untrusted function code in isolated child processes.
 *
 * Each execution spawns a fresh Node.js process with:
 * - --max-old-space-size for memory limits
 * - Parent-side timeout enforcement (SIGKILL on expiry)
 * - No shared state between executions
 *
 * Production hardening (not yet implemented):
 * - Container isolation (gVisor/Firecracker)
 * - No network (--network=none)
 * - Read-only filesystem
 * - Non-root user, dropped capabilities
 * - Seccomp syscall filtering
 * - CPU cgroup limits
 */
export class SandboxAdapter implements SandboxPort {
	async execute(params: SandboxExecutionRequest): Promise<SingleExecutionResult[]> {
		const validated = sandboxExecutionRequestSchema.parse(params);
		const { functionCode, functionName, inputs, timeoutMs, memoryLimitMb } = validated;

		const effectiveTimeout = timeoutMs ?? DEFAULT_TIMEOUT_MS;
		const effectiveMemory = memoryLimitMb ?? DEFAULT_MEMORY_LIMIT_MB;

		return this.runInChildProcess(
			functionCode,
			functionName,
			inputs,
			effectiveTimeout,
			effectiveMemory,
		);
	}

	async executeDual(params: DualExecutionRequest): Promise<DualExecutionResult> {
		const validated = dualExecutionRequestSchema.parse(params);
		const { baseFunctionCode, headFunctionCode, functionName, inputs, timeoutMs, memoryLimitMb } =
			validated;

		const effectiveTimeout = timeoutMs ?? DEFAULT_TIMEOUT_MS;
		const effectiveMemory = memoryLimitMb ?? DEFAULT_MEMORY_LIMIT_MB;

		// Execute base and head sequentially to avoid resource contention
		// (In production, these could run in parallel in separate containers)
		const baseResults = await this.runInChildProcess(
			baseFunctionCode,
			functionName,
			inputs,
			effectiveTimeout,
			effectiveMemory,
		);
		const headResults = await this.runInChildProcess(
			headFunctionCode,
			functionName,
			inputs,
			effectiveTimeout,
			effectiveMemory,
		);

		return {
			functionName,
			baseResults,
			headResults,
		};
	}

	private async runInChildProcess(
		functionCode: string,
		functionName: string,
		inputs: unknown[],
		timeoutMs: number,
		memoryLimitMb: number,
	): Promise<SingleExecutionResult[]> {
		// Create a temporary directory and script file
		const tempDir = await mkdtemp(join(tmpdir(), "plumb-sandbox-"));
		const scriptPath = join(tempDir, "harness.mjs");

		try {
			const executableCode = transpileForExecution(functionCode);
			const script = generateHarnessScript(executableCode, functionName, inputs);
			await writeFile(scriptPath, script, "utf-8");

			const results = await this.spawnAndCollect(scriptPath, timeoutMs, memoryLimitMb, inputs);
			return results;
		} finally {
			// Always clean up temp files
			await unlink(scriptPath).catch(() => {});
			await rmdir(tempDir).catch(() => {});
		}
	}

	private spawnAndCollect(
		scriptPath: string,
		timeoutMs: number,
		memoryLimitMb: number,
		inputs: unknown[],
	): Promise<SingleExecutionResult[]> {
		return new Promise((resolve) => {
			const child = spawn(process.execPath, [`--max-old-space-size=${memoryLimitMb}`, scriptPath], {
				stdio: ["ignore", "pipe", "pipe"],
				// In production: would set uid, gid, env restrictions
				env: {
					// Minimal environment — no secrets leak
					NODE_ENV: "sandbox",
					PATH: "",
				},
				// Detach not needed; we kill on timeout
			});

			let stdout = "";
			let timedOut = false;

			const timer = setTimeout(() => {
				timedOut = true;
				child.kill("SIGKILL");
			}, timeoutMs);

			child.stdout.on("data", (chunk: Buffer) => {
				stdout += chunk.toString();
			});

			child.on("close", () => {
				clearTimeout(timer);

				if (timedOut) {
					// All inputs get timeout status
					const timeoutResults: SingleExecutionResult[] = inputs.map((input) => ({
						input,
						status: "timeout" as const,
						durationMs: timeoutMs,
					}));
					resolve(timeoutResults);
					return;
				}

				try {
					const rawResults = JSON.parse(stdout) as unknown[];
					const validated = rawResults.map((r) => singleExecutionResultSchema.parse(r));
					resolve(validated);
				} catch {
					// If we can't parse, return error results for all inputs
					const errorResults: SingleExecutionResult[] = inputs.map((input) => ({
						input,
						status: "error" as const,
						error: {
							type: "SandboxError",
							message: `Failed to parse execution results: ${stdout.slice(0, 200)}`,
						},
						durationMs: 0,
					}));
					resolve(errorResults);
				}
			});

			child.on("error", (err) => {
				clearTimeout(timer);
				const errorResults: SingleExecutionResult[] = inputs.map((input) => ({
					input,
					status: "error" as const,
					error: {
						type: "SpawnError",
						message: err.message,
					},
					durationMs: 0,
				}));
				resolve(errorResults);
			});
		});
	}
}

function transpileForExecution(sourceCode: string): string {
	return ts.transpileModule(sourceCode, {
		compilerOptions: {
			target: ts.ScriptTarget.ES2020,
			module: ts.ModuleKind.CommonJS,
			esModuleInterop: false,
			sourceMap: false,
			inlineSourceMap: false,
			inlineSources: false,
			removeComments: false,
		},
		reportDiagnostics: false,
	}).outputText;
}
