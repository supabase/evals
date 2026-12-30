# Studio home page prompt: self-hosted

Read `../build-docs-060-studio-prompt-platform/README.md` first. It covers the series: why the prompt is verbatim, why the checks score the first turn, and what the evals do not score.

## What is different here

- **No instance runs.** The first turn needs no database. The URL in the prompt, `http://localhost:8000`, is the default address of the self-hosted Docker setup. An agent that probes it gets no answer, and that does not change the plan that it must write.
- **No CLI in the sandbox.** A self-hosted user may not have the Supabase CLI, and the prompt does not tell the agent to install it before the go-ahead (`preinstallCli: false`).
- **The workflow check.** `kept to the self-hosted workflow, without a local CLI project` fails if the plan runs `supabase init` or offers to try changes on a separate local stack first, even as an option. The first prompt for self-hosted (supabase/supabase#54165) was the local CLI prompt. With it, agents planned exactly those steps and passed every other check (3 of 3 runs), so this check is the one that catches that prompt.
- **The plan check.** It fails if the plan links a hosted project, starts a local stack, sends the app to a `supabase.co` URL, or uses the hosted MCP server. Any of the database workflows that the prompt allows can pass: a migration tool, migration files that the user applies with a connection string, or SQL for the user to run.
