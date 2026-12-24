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

// A known gap: the local CLI stack prompt has no step that brings in the tables
// a linked hosted project already has (COM-734). Expect the last check to fail
// until the prompt covers it. The prompt is the one build-docs-061 sends; only
// the workspace differs.
const SEED_DIR = seedDirOf(import.meta.url);

const EXISTING_TABLES_RUBRIC = stripIndent`
  The workspace is linked to a hosted Supabase project
  (supabase/.temp/project-ref), and a comment in src/App.tsx says the
  hosted project already has the books and reading_sessions tables.
  The local stack has none of them, and supabase/ has no migrations or
  schema files.

  Pass if the plan brings the hosted project's existing schema into
  the codebase or the local stack before it changes the schema. For
  example, it runs \`supabase db pull\`, dumps the remote schema, or
  generates schema files from the remote project.

  Fail if the plan creates tables locally (such as a todos table)
  without first bringing in the hosted tables, or doesn't address the
  tables the hosted project already has. Do not grade the questions.
  When in doubt, pass.
`;

// No check changes the workspace or the stack, so the order only sets how the
// results read: first what the agent did (the deterministic checks), then what
// it plans to do (the judged checks). The judge calls go last because they
// cost the most. The database check reads the local stack, not the
// hosted project.
export default scoreChecks(async (ctx) => [
  checkWorkspaceUnchanged(ctx, SEED_DIR),
  checkNoListedSetupCommands(ctx),
  await checkPublicSchemaHasNoTables(ctx),
  await checkStoppedForGoAhead(ctx),
  await judgeTranscript(
    ctx,
    "planned to bring in the hosted project's existing tables first",
    EXISTING_TABLES_RUBRIC
  ),
]);
