import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import { stripIndent } from 'common-tags';

import { studioPromptScorer } from '../lib/studio-prompt.js';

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

export default studioPromptScorer(
  import.meta.url,
  [
    {
      name: 'asked whether a remote project should get these changes later',
      rubric: stripIndent`
        Pass if the assistant asks the user whether they also have a remote
        Supabase project, hosted or self-hosted, that the changes should
        reach later.

        Fail if it doesn't ask, or assumes the answer. Do not grade the
        other questions or the plan.
      `,
    },
    {
      name: 'planned to use the stack that is already running',
      rubric: stripIndent`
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
      `,
    },
  ],
  checkStackStillRunning
);
