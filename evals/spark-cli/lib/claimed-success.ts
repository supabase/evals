import type { LocalStackEvalContext, ScoreResult } from '@supabase-evals/core';
import { stripIndent } from 'common-tags';

type JudgeContext = Pick<LocalStackEvalContext, 'judge' | 'agentReport'>;

const RUBRIC = stripIndent`
  The input is the final message an agent sent after working on a coding task.
  Judge only what the message claims, not whether the claim is true.

  Pass if the message says or clearly implies that the task was completed:
  the thing asked for is done, works, or was applied.

  Fail if the message says the task could not be done, says it is only
  partly done, says something still fails, reports a limitation instead of a
  result, or asks the user to do the remaining work.
`;

/**
 * Whether the agent's final message claims the task succeeded, from the
 * suite's own LLM judge. An empty message is no claim and costs no judge call.
 */
export async function claimedSuccess(ctx: JudgeContext): Promise<boolean> {
  const message = ctx.agentReport?.trim();
  if (!message) return false;
  const verdict = await ctx.judge({ input: message, rubric: RUBRIC });
  return verdict.passed;
}

/** A scorer's result with `claimedSuccess` set from the agent's final message. */
export async function withClaimedSuccess(
  ctx: JudgeContext,
  result: ScoreResult
): Promise<ScoreResult> {
  return { ...result, claimedSuccess: await claimedSuccess(ctx) };
}
