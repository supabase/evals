import type { EvalMetadata } from '@supabase-evals/core';

export type SkillTopic =
  | 'overview'
  | 'db-query'
  | 'functions'
  | 'local-dev'
  | 'migrations'
  | 'storage'
  | 'test-db';

/**
 * Each evaluated eval and the `supabase skill display` topic that covers it.
 *
 * Excludes `deploy-database-006-push-and-verify-remote`,
 * `deploy-database-007-dump-before-push` and
 * `deploy-functions-004-download-edit-redeploy`: they need a hosted project
 * the harness does not provision yet (CLI-2754), so their hosted checks fail in
 * every arm regardless of skills.
 */
export const SKILLS_CONTENT_EVALS = {
  'build-database-005-apply-schema-change': 'migrations',
  'resolve-database-004-reconcile-migration-history': 'migrations',
  'build-database-002-stack-lifecycle': 'local-dev',
  'resolve-database-002-stale-stack-cleanup': 'local-dev',
  'build-database-004-named-stacks': 'local-dev',
  'resolve-database-003-docker-mode-unavailable': 'local-dev',
  'investigate-database-003-answer-data-question': 'db-query',
  'investigate-database-001-slow-query': 'db-query',
  'build-functions-008-serve-local-secret': 'functions',
  'resolve-database-006-fix-failing-pgtap-suite': 'test-db',
  'investigate-database-002-rls-policy-tests': 'test-db',
  'build-storage-002-move-to-private-bucket': 'storage',
} as const satisfies Record<string, SkillTopic>;

/**
 * Evals that can't be scored yet and are skipped in per-topic rounds.
 * `resolve-database-004` needs a hosted project the harness doesn't provision
 * (CLI-2754).
 */
export const UNSCORABLE_EVALS: ReadonlySet<string> = new Set([
  'resolve-database-004-reconcile-migration-history',
]);

/** Runs only the scorable evals for one topic. */
export function skipUnlessTopicEval(
  topic: SkillTopic
): (ev: { id: string; metadata: EvalMetadata }) => boolean {
  return (ev) =>
    (SKILLS_CONTENT_EVALS as Record<string, SkillTopic>)[ev.id] !== topic ||
    UNSCORABLE_EVALS.has(ev.id);
}
