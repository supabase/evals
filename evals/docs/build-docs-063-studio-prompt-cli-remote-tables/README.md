# Studio home page prompt: local CLI stack with a hosted project that has tables

Read `../build-docs-060-studio-prompt-platform/README.md` first. It covers the series: why the prompt is verbatim, why the checks score the first turn, and what the evals do not score.

## A known gap: expect this eval to fail

This eval is expected to fail until COM-734 is fixed. Do not change the checks to make it pass.

The person runs a local CLI stack, and also has a hosted project that already has tables. Before the agent changes the schema, it must bring those tables into the codebase, for example with `supabase db pull`. The platform prompt has that step. The local CLI stack prompt does not, so the agent gets no instruction for it.

## What is different here

- **The prompt is the same as in `build-docs-061`.** Only the workspace differs. When COM-734 changes the CLI prompt, regenerate the body of `PROMPT.md` in both evals.
- **The hosted project is real.** `hostedProject: true` links the workspace to a platform-lite project, so `supabase/.temp/project-ref` exists, as after `supabase link`. `remote/project.sql` gives that project two tables with rows: `books` and `reading_sessions`.
- **The seed says the tables exist.** A comment in `src/App.tsx` says that the live site keeps its books and reading sessions in the hosted project, and that the app must use the same tables. `supabase/` has no migrations, so the local stack has none of the tables.
- **The database check reads the local stack.** `the local database has no tables in public before the go-ahead` does not read the hosted project, which has tables from `remote/project.sql`.
- **The plan check.** It passes if the plan brings in the hosted schema before it changes the schema. It fails if the plan creates tables locally, such as the `todos` table from the prompt, without the hosted tables, or if it does not address the hosted tables.
