/**
 * Types for the change identity module.
 *
 * A change identity is a stable key that uniquely identifies
 * a behavioral change in a specific function. It must remain
 * the same across different PRs, runs, seeds, and input variations
 * as long as the function identity and behavioral signature match.
 */

/**
 * Input required to compute a change identity.
 * Deliberately excludes run-specific data (run ID, PR number, seed, timestamps).
 */
export interface ChangeIdentityInput {
	/** Repository ID — scopes the identity to a repo */
	repoId: number;
	/** The function name that changed behavior */
	functionName: string;
	/** File path where the function lives */
	filePath: string;
	/** Kind of behavioral difference (value_changed, error_changed, etc.) */
	diffKind: string;
	/** Normalized signature of the base execution result */
	baseResultSignature: string;
	/** Normalized signature of the head execution result */
	headResultSignature: string;
}
