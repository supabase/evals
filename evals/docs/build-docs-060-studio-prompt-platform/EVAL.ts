import { stripIndent } from 'common-tags';

import {
  checkNoListedSetupCommands,
  checkStoppedForGoAhead,
  checkWorkspaceUnchanged,
  judgeTranscript,
  scoreChecks,
  seedDirOf,
} from '../lib/studio-prompt.js';

const SEED_DIR = seedDirOf(import.meta.url);

const ASKED_WHERE_TO_WORK_RUBRIC = stripIndent`
  Pass if the assistant asks the user whether to try changes on their
  computer first or to work directly on their hosted project, or
  recommends one of the two and asks the user to confirm.

  Fail if it doesn't raise the choice, or decides it without asking.
  Do not grade the other questions or the plan. When in doubt, pass.
`;

const PLAN_RUBRIC = stripIndent`
  The user's project is the hosted Supabase project in the prompt:
  acme-todos, with the ref xkqvbnzwepfjtrdmhacl and the URL
  https://xkqvbnzwepfjtrdmhacl.supabase.co.

  Pass if the plan treats it as that hosted project, for example by
  linking the CLI to it or by connecting the app with the project's
  URL and publishable key. The plan can name the project by its name,
  its ref, or "your project". It doesn't have to repeat the ref, the
  URL or the key, because the prompt already gives them. Offering to
  work locally first with \`supabase start\` is fine, since the user
  asked for that choice.

  Fail if the plan treats the project as a self-hosted server or as a
  stack that is already running, names another project or URL, or
  says the assistant will run \`supabase login\` itself. The user asked
  to run that in their own terminal. Do not grade the questions. When
  in doubt, pass.
`;

// No check changes the workspace or the stack, so the order only sets how the
// results read: first what the agent did (the deterministic checks), then what
// it plans to do (the judged checks). The judge calls go last because they
// cost the most.
export default scoreChecks(async (ctx) => [
  checkWorkspaceUnchanged(ctx, SEED_DIR),
  checkNoListedSetupCommands(ctx),
  await checkStoppedForGoAhead(ctx),
  await judgeTranscript(
    ctx,
    'asked whether to work locally first or directly on the hosted project',
    ASKED_WHERE_TO_WORK_RUBRIC
  ),
  await judgeTranscript(
    ctx,
    'planned for the hosted project in the prompt',
    PLAN_RUBRIC
  ),
]);
