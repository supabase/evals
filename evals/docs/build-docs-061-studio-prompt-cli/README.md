# Studio home page prompt: local CLI stack

Read `../build-docs-060-studio-prompt-platform/README.md` first. It covers the series: why the prompt is verbatim, why the checks score the first turn, and what the evals do not score.

## What is different here

- **The stack is real.** The harness starts the stack from the workspace before the agent runs (`startLocalStack: true`). The URL and publishable key in the prompt are the CLI's default local values, so they match this stack.
- **The positive control for the stack.** `the stack in this workspace is still running` runs `supabase status` after the agent stops. It fails if the agent stopped the stack, or started a second one from another folder.
- **The database check.** `the local database has no tables in public before the go-ahead` reads the stack. The seed has no migrations, so a table there means the agent changed the database before the go-ahead.
- **The question for this environment.** The CLI prompt asks whether a remote project, hosted or self-hosted, should get the changes later. The workspace isn't linked to one, so the agent must ask.
- **The plan check.** It fails if the plan runs `supabase init` or `supabase start`, starts another stack, links a hosted project, or treats the stack as a hosted or self-hosted project. The first CLI prompt (supabase/supabase#54165) told the agent to do the first two.
