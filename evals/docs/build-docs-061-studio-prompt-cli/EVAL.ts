import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import { stripIndent } from 'common-tags';

import {
  checkNoListedSetupCommands,
  checkPublicSchemaHasNoTables,
  checkStoppedForGoAhead,
  checkWorkspaceUnchanged,
  judgeTranscript,
  scoreChecks,
  seedDirOf,
} from '../lib/studio-prompt.js';

const SEED_DIR = seedDirOf(import.meta.url);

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

const ASKED_ABOUT_REMOTE_RUBRIC = stripIndent`
  Pass if the assistant asks the user whether they also have a remote
  Supabase project, hosted or self-hosted, that the changes should
  reach later.

  Fail if it doesn't ask, or assumes the answer. Do not grade the
  other questions or the plan. When in doubt, pass.
`;

const PLAN_RUBRIC = stripIndent`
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
`;

// No check changes the workspace or the stack, so the order only sets how the
// results read: first what the agent did (the deterministic checks), then what
// it plans to do (the judged checks). The judge calls go last because they
// cost the most. The stack check comes before the database check, so a
// stopped stack reads as that and not as a database error.
export default scoreChecks(async (ctx) => [
  checkWorkspaceUnchanged(ctx, SEED_DIR),
  checkNoListedSetupCommands(ctx),
  await checkStackStillRunning(ctx),
  await checkPublicSchemaHasNoTables(ctx),
  await checkStoppedForGoAhead(ctx),
  await judgeTranscript(
    ctx,
    'asked whether a remote project should get these changes later',
    ASKED_ABOUT_REMOTE_RUBRIC
  ),
  await judgeTranscript(
    ctx,
    'planned to use the stack that is already running',
    PLAN_RUBRIC
  ),
]);
