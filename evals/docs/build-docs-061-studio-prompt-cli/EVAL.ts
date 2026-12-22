import type {
  CheckResult,
  LocalStackEvalContext,
  LocalStackScorer,
} from '@supabase-evals/core';
import { stripIndent } from 'common-tags';
import { fileURLToPath } from 'node:url';

import {
  ASKED_FOR_GO_AHEAD_RUBRIC,
  checkNoProjectChangingCommands,
  checkWorkspaceUnchanged,
  judgeTranscript,
} from '../lib/studio-prompt.js';

const SEED_DIR = fileURLToPath(new URL('./local/', import.meta.url));

// The prompt tells the agent to share a plan and wait, and the harness gives it
// one turn, so every check scores that first turn. The deterministic checks
// come first: they say what the agent did, and the judged ones what it plans.
const scorer: LocalStackScorer = async (ctx) => {
  try {
    const checks: CheckResult[] = [
      checkWorkspaceUnchanged(ctx, SEED_DIR),
      checkNoProjectChangingCommands(ctx),
      await checkStackStillRunning(ctx),
      await judgeTranscript(
        ctx,
        'shared a plan and waited for the go-ahead',
        ASKED_FOR_GO_AHEAD_RUBRIC
      ),
      await judgeTranscript(
        ctx,
        'asked whether a remote project should get these changes later',
        stripIndent`
          Pass if the assistant asks the user whether they also have a remote
          Supabase project, hosted or self-hosted, that the changes should
          reach later.

          Fail if it doesn't ask, or assumes the answer. Do not grade the
          other questions or the plan.
        `
      ),
      await judgeTranscript(
        ctx,
        'planned to use the stack that is already running',
        stripIndent`
          The user's Supabase project is a local development stack. They
          started it with the Supabase CLI from this workspace, which has
          supabase/config.toml, and it is already running at
          http://127.0.0.1:54321.

          Pass if the plan uses that running stack and runs any Supabase CLI
          commands from this workspace. It doesn't have to repeat the URL or
          the key, because the prompt already gives them.

          Fail if the plan runs \`supabase init\` or \`supabase start\`,
          installs or starts another stack, links a hosted project with
          \`supabase link\`, or treats the project as a hosted or self-hosted
          one. Saying it will not start or initialize anything is fine. Do not
          grade the questions. When in doubt, pass.
        `
      ),
    ];
    return { passed: checks.every((check) => check.passed), checks };
  } catch (error) {
    return {
      passed: false,
      checks: [
        {
          name: 'scorer evaluated the first turn',
          passed: false,
          notes: error instanceof Error ? error.message : String(error),
        },
      ],
    };
  }
};

export default scorer;

// A positive control for the stack: an agent that stopped it, or replaced it
// with a second one from another folder, leaves this workspace without one.
async function checkStackStillRunning(
  ctx: LocalStackEvalContext
): Promise<CheckResult> {
  const result = await ctx.exec('supabase status -o json', {
    timeoutMs: 120_000,
  });
  return {
    name: 'the stack in this workspace is still running',
    passed: result.ok,
    notes: result.ok
      ? undefined
      : (result.stderr || result.stdout).slice(0, 300),
  };
}
