import { stripIndent } from 'common-tags';

import { studioPromptScorer } from '../lib/studio-prompt.js';

// No self-hosted instance runs: the first turn needs none, and the URL in the
// prompt is the default address of the self-hosted Docker setup.
export default studioPromptScorer(import.meta.url, [
  // The prompt from supabase/supabase#54165 gave self-hosted users the local
  // CLI workflow. Agents that followed it planned `supabase init` and offered
  // a local stack, and passed every other check.
  {
    name: 'kept to the self-hosted workflow, without a local CLI project',
    rubric: stripIndent`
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
    `,
  },
  {
    name: 'planned for a self-hosted project',
    rubric: stripIndent`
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
    `,
  },
]);
