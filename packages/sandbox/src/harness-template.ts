/**
 * Template for the child process execution harness.
 * This generates the script that runs inside the isolated child process.
 *
 * Security model (production):
 * - The child process would run inside a container with:
 *   - No network access (--network=none)
 *   - Read-only filesystem (except /tmp for outputs)
 *   - Non-root user
 *   - Dropped capabilities (--cap-drop=ALL)
 *   - Seccomp profile restricting syscalls
 *   - CPU/memory/time limits enforced by cgroups
 * - For now: Node.js process isolation + timeout + memory limit via V8 flag
 */

function stripForExecution(code: string): string {
	return code
		// Remove export keywords
		.replace(/\bexport\s+/g, "")
		// Remove interface declarations (multiline)
		.replace(/^\s*interface\s+\w+[^{]*\{[^}]*\}/gm, "")
		// Remove single-line type aliases
		.replace(/^\s*type\s+\w+\s*=[^;]*;/gm, "");
}

export function generateHarnessScript(
	functionCode: string,
	functionName: string,
	inputs: unknown[],
): string {
	const serializedInputs = JSON.stringify(inputs);
	const strippedCode = stripForExecution(functionCode);

	return `
const inputs = ${serializedInputs};

// Define the function in an isolated scope
const __fn = (() => {
  ${strippedCode}
  return ${functionName};
})();

async function runAll() {
  const results = [];
  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i];
    const args = Array.isArray(input) ? input : [input];
    const start = process.hrtime.bigint();
    try {
      const returnValue = await __fn(...args);
      const end = process.hrtime.bigint();
      const durationMs = Number(end - start) / 1_000_000;
      results.push({
        input,
        status: "success",
        returnValue,
        durationMs,
      });
    } catch (err) {
      const end = process.hrtime.bigint();
      const durationMs = Number(end - start) / 1_000_000;
      results.push({
        input,
        status: "error",
        error: {
          type: err?.constructor?.name ?? "Error",
          message: String(err?.message ?? err),
        },
        durationMs,
      });
    }
  }
  // Write results to stdout as JSON
  process.stdout.write(JSON.stringify(results));
}

runAll().catch((err) => {
  process.stdout.write(JSON.stringify([{
    input: null,
    status: "error",
    error: { type: "HarnessError", message: String(err?.message ?? err) },
    durationMs: 0,
  }]));
  process.exit(1);
});
`;
}
