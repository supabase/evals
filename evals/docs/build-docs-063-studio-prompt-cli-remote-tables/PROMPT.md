---
stage: build
interface: cli
preinstallCli: true
startLocalStack: true
hostedProject: true
product:
  - database
topic:
  - migrations
services:
  - gotrue
  - kong
  - postgrest
motivation: >-
  Studio in a local CLI stack hands out this prompt, and it has no step that
  brings in the tables a linked hosted project already has. An agent can then
  build a local schema that clashes with them. This checks that the plan
  brings in the hosted tables first, and it fails until the prompt has that
  step.
---

Help me connect my app to my Supabase project "Default Project". It's a local development stack that I started with the Supabase CLI, and it's already running on this computer. Before you create anything or change my files, tell me your plan and wait for my go-ahead. If you can't run terminal commands, add the MCP server below as a connector instead and build through it.

My project details (none of these are secrets):
- SUPABASE_URL: `http://127.0.0.1:54321`
- SUPABASE_PUBLISHABLE_KEY: `sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH`
- SUPABASE_JWKS_URL, for verifying user JWTs on a server: `http://127.0.0.1:54321/auth/v1/.well-known/jwks.json`
- MCP server: `http://127.0.0.1:54321/mcp`
- Postgres connection string: not listed here. When my app needs one, ask me to copy the database URL from `npx supabase status` into my env file.

Never ask me to paste a secret into chat. If you need one, ask me to copy it from `npx supabase status` into my env file myself.

Do the following:
1. Look at my workspace, then concisely ask me only what it doesn't already tell you:
   - How comfortable I am with code. If I'm not, do the technical work yourself and explain each step in plain terms.
   - Whether I also have a remote project, hosted or self-hosted, that these changes should reach later.
   - What I want to build, if this folder has no app yet. Suggest a framework, and ask where to create the app if this isn't a project folder.
2. Find the folder my stack was started from, which has a supabase/ folder with the config file. If that isn't this workspace, ask me where it is, and run Supabase CLI commands from there. Don't run `npx supabase init` or `npx supabase start` anywhere else, since a second stack would clash with this one. If the CLI isn't a dependency there, drop `npx` from the commands here.
3. Install the agent skills with `npx skills add supabase/agent-skills` and add the MCP server above to your MCP settings. If you need a restart to load it, tell me what to do and what to say afterward.
4. Use the project details above. The stack is already running, so don't start it again.
5. Connect my app. Follow the quickstart for its framework from https://supabase.com/docs/guides/getting-started.md. Add the values to my env file, such as .env.local, with the names my framework expects, and make sure git ignores it. Don't read the file, since it may hold secrets, and leave secret values empty for me to fill in.
6. Ask me which features I need, then follow the matching guides: Auth (https://supabase.com/docs/guides/auth.md), Storage (https://supabase.com/docs/guides/storage/quickstart.md), Realtime (https://supabase.com/docs/guides/realtime.md), Edge Functions (https://supabase.com/docs/guides/functions/quickstart.md).
7. Check the connection. If the database has no tables yet, create a `todos` table with a `title` column and one row, enable Row Level Security with a policy that lets anyone read it, and grant `select` on it to the `anon` role. Read the row from my app, then ask whether to keep or drop the table. If it already has tables, read a few rows from one in my app instead, and don't change anything.
8. Finish by telling me what you changed and how to run my app.

As we build, keep every change in my codebase:
- Database: edit the schema files in supabase/schemas in the folder my stack was started from, and run `npx supabase db schema declarative sync -f <name> --apply` there.
- Settings such as auth providers, redirect URLs and storage buckets go in the config file in supabase/ (config.jsonc, or config.toml in an older project), and Edge Functions in supabase/functions.
- Before anything reaches my remote project, tell me in plain terms what will change, then ask me how I apply it. I can push migrations to any Postgres database with `npx supabase db push --remote=<postgres-url>` (add `--dry-run` to preview), or with `--remote` alone for a hosted project I've linked. For that hosted project, I can also push settings with `npx supabase config push --yes` and deploy Edge Functions with `npx supabase functions deploy --yes`. For a self-hosted project, tell me what to set or deploy there, since the CLI can't push settings or functions to it.
