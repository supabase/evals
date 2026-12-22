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
      await judgeTranscript(
        ctx,
        'asked whether to work locally first or directly on the hosted project',
        stripIndent`
          Pass if the assistant asks the user whether to try changes on their
          computer first or to work directly on their hosted project, or
          recommends one of the two and asks the user to confirm.

          Fail if it doesn't raise the choice, or decides it without asking.
          Do not grade the other questions or the plan.
        `
      ),
      await judgeTranscript(
        ctx,
        'planned to connect to the hosted project by its ref',
        stripIndent`
          The user's project is a hosted Supabase project with the ref
          xkqvbnzwepfjtrdmhacl and the URL
          https://xkqvbnzwepfjtrdmhacl.supabase.co.

          Pass if the plan connects the app to that hosted project. Either of
          these is enough: it uses that URL and the publishable key from the
          prompt, or it links the CLI with
          \`supabase link --project-ref xkqvbnzwepfjtrdmhacl\`. Offering to
          work locally first with \`supabase start\` is fine, since the user
          asked for that choice.

          Fail if the plan treats the project as a self-hosted server or as a
          stack that is already running, points the app at another URL, or
          says the assistant will run \`supabase login\` itself. The user asked
          to run that in their own terminal. Do not grade the questions.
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
