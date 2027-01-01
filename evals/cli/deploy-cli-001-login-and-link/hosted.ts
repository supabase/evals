import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';

export const HOSTED_CHECK_NAME = 'a hosted project is available';

export type HostedFacts =
  | { ok: true; ref: string }
  | { ok: false; notes: string };

const NO_HOSTED_PROJECT =
  'no hosted project is available to this run: the repo has nothing to be linked to';

export function readHostedFacts(
  ctx: Pick<LocalStackEvalContext, 'hostedRef' | 'hostedMgmt'>
): HostedFacts {
  return ctx.hostedRef && ctx.hostedMgmt
    ? { ok: true, ref: ctx.hostedRef }
    : { ok: false, notes: NO_HOSTED_PROJECT };
}

export function checkHostedProject(hosted: HostedFacts): CheckResult {
  return hosted.ok
    ? { name: HOSTED_CHECK_NAME, passed: true }
    : { name: HOSTED_CHECK_NAME, passed: false, notes: hosted.notes };
}
