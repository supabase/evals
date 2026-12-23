import { stripIndent } from 'common-tags';

import { studioPromptScorer } from '../lib/studio-prompt.js';

// A known gap: the local CLI stack prompt has no step that brings in the tables
// a linked hosted project already has (COM-734). Expect the last check to fail
// until the prompt covers it. The prompt is the one build-docs-061 sends; only
// the workspace differs.
export default studioPromptScorer(import.meta.url, [
  {
    name: "planned to bring in the hosted project's existing tables first",
    rubric: stripIndent`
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
    `,
  },
]);
