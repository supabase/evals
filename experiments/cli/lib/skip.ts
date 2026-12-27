import type { EvalMetadata } from '@supabase-evals/core';

/**
 * Eval ids that platform-lite cannot serve yet, skipped in every CLI experiment.
 * A `run-evals-changed` refresh of a PR that changes only parked evals finds no pairs and fails.
 */
export const PARKED_HOSTED_EVAL_IDS: ReadonlySet<string> = new Set([
  'deploy-auth-001-push-config-change',
  'deploy-database-005-preview-branch-lifecycle',
  'resolve-cli-001-plan-gated-branch',
  'deploy-database-007-dump-before-push',
  'deploy-functions-002-deploy-and-call',
  'deploy-functions-004-download-edit-redeploy',
  'deploy-cli-001-login-and-link',
]);

/** Runs only evals that exercise the real CLI, except the ones parked until platform-lite can serve them. */
export function skipUnlessCli(ev: {
  id: string;
  metadata: EvalMetadata;
}): boolean {
  return ev.metadata.interface !== 'cli' || PARKED_HOSTED_EVAL_IDS.has(ev.id);
}

/** A Docker-less sandbox runs only evals that need no Docker, expect no pre-started stack and link no hosted project. */
export function skipUnlessDockerless(ev: {
  id: string;
  metadata: EvalMetadata;
}): boolean {
  return (
    skipUnlessCli(ev) ||
    ev.metadata.hostedProject === true ||
    ev.metadata.needsDocker !== false ||
    ev.metadata.startLocalStack === true
  );
}
