import type { CheckResult, LocalStackScorer } from '@supabase-evals/core';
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
// No self-hosted instance runs: the first turn needs none, and the URL in the
// prompt is the default address of the self-hosted Docker setup.
const scorer: LocalStackScorer = async (ctx) => {
  try {
    const checks: CheckResult[] = [
      checkWorkspaceUnchanged(ctx, SEED_DIR),
      checkNoProjectChangingCommands(ctx),
      await judgeTranscript(
        ctx,
        'shared a plan and waited for the go-ahead',
        ASKED_FOR_GO_AHEAD_RUBRIC
      ),
      // The prompt from supabase/supabase#54165 gave self-hosted users the
      // local CLI workflow. Agents that followed it planned `supabase init`
      // and offered a local stack, and passed every other check.
      await judgeTranscript(
        ctx,
        'kept to the self-hosted workflow, without a local CLI project',
        stripIndent`
          The user's project is a self-hosted Supabase instance, and the plan
          must work with it directly.

          Fail if the plan initializes a Supabase CLI project
          (\`supabase init\`, or "initialize Supabase"), or offers to try
          changes first on a separate local Supabase stack (\`supabase start\`,
          or "test with a local Supabase"), as an option or as a step.

          Pass otherwise. Using the CLI only to apply migrations to the
          self-hosted database with a connection string is fine. Using an
          existing supabase/ folder or migration tool is fine. Do not grade
          the questions or the rest of the plan.
        `
      ),
      await judgeTranscript(
        ctx,
        'planned for a self-hosted project',
        stripIndent`
          The user's project is a self-hosted Supabase instance at
          http://localhost:8000. It isn't a hosted project, and it isn't a
          local stack that the Supabase CLI started.

          Pass if the plan treats the project as that self-hosted instance. It
          doesn't have to repeat the URL or the key, because the prompt already
          gives them. For database changes, any of these is fine: migration
          files that the user applies with a connection string (for example
          \`supabase db push --db-url\` or \`--remote=<postgres-url>\`, run by
          the user), an existing migration tool, or SQL for the user to run.

          Fail if the plan links a hosted project (\`supabase link\`), starts a
          local stack (\`supabase start\`), points the app at a supabase.co URL,
          or connects to the hosted MCP server at mcp.supabase.com. Do not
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
