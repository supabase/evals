---
stage: build
interface: cli
preinstallCli: false
product:
  - database
  - data-api
topic:
  - self-hosting
  - sdk
motivation: DOCS-1987 and COM-733. Self-hosted Studio hands out this prompt. The first version gave self-hosted users the local CLI workflow, which the CLI cannot apply to a self-hosted project. The body is the prompt verbatim, so read README.md before editing it.
---

Help me connect my app to my self-hosted Supabase project. It isn't a hosted project, so the Supabase CLI can't link to it, but the CLI still reaches its database with a connection string. Before you create anything or change my files, tell me your plan and wait for my go-ahead.

My project's settings and secrets are in my self-hosted configuration (https://supabase.com/docs/guides/self-hosting/docker.md), which usually isn't in this workspace. I know where it is, so ask me for the values you need from it, except secrets.

For other self-hosting how-tos, see https://supabase.com/docs/guides/self-hosting, or run `ssh supabase.sh` (no password needed) and look in /supabase/docs/guides/self-hosting.

My project details (none of these are secrets):
- SUPABASE_URL: `http://localhost:8000`
- SUPABASE_PUBLISHABLE_KEY: `sb_publishable_c2VsZi1ob3N0ZWQtZml4dHVyZQ_Lm4Rt9Qa`
- SUPABASE_JWKS_URL, for verifying user JWTs on a server: `http://localhost:8000/auth/v1/.well-known/jwks.json`
- MCP server: `http://localhost:8000/mcp`. It's blocked until I enable it, and then it only accepts the IP addresses I allow (https://supabase.com/docs/guides/self-hosting/enable-mcp.md).
- Postgres connection strings. The default setup only publishes the connection pooler:
   - Session pooler, for long-running servers and migrations: `postgresql://postgres.[POOLER_TENANT_ID]:[YOUR-DATABASE-PASSWORD]@localhost:5432/postgres`
   - Transaction pooler, for serverless functions (no prepared statements): `postgresql://postgres.[POOLER_TENANT_ID]:[YOUR-DATABASE-PASSWORD]@localhost:6543/postgres`
   - Direct, only after I confirm that I've exposed Postgres (https://supabase.com/docs/guides/self-hosting/accessing-postgres.md): `postgresql://postgres:[YOUR-DATABASE-PASSWORD]@localhost:5432/postgres`
   `[POOLER_TENANT_ID]` is the `POOLER_TENANT_ID` value from my self-hosted configuration. It isn't a secret, so ask me for it.
   `[YOUR-DATABASE-PASSWORD]` is the `POSTGRES_PASSWORD` value from my self-hosted configuration. It is a secret, so I add it to my app's env file myself.

Never ask me to paste a secret into chat. If you need one, ask me to add it to my env file myself from my self-hosted configuration.

Do the following:
1. Look at my workspace, then concisely ask me only what it doesn't already tell you:
   - How comfortable I am with code. If I'm not, do the technical work yourself and explain each step in plain terms.
   - What I want to build, if this folder has no app yet. Suggest a framework, and ask where to create the app if this isn't a project folder.
2. Install the agent skills with `npx skills add supabase/agent-skills`. If you need a restart to load them, tell me what to do and what to say afterward.
3. If the MCP server above accepts connections, add it to your MCP settings. If it doesn't, ask me whether I reach it at another address, such as through an SSH tunnel, and use that one. If I haven't enabled it, carry on without it and remind me that I can.
4. Connect my app, using the project details above. Follow the quickstart for its framework from https://supabase.com/docs/guides/getting-started.md. Add the values to my env file, such as .env.local, with the names my framework expects, and make sure git ignores it. Don't read the file, since it may hold secrets, and leave secret values empty for me to fill in.
5. Ask me which features I need, then follow the matching guides: Auth (https://supabase.com/docs/guides/auth.md), Storage (https://supabase.com/docs/guides/storage/quickstart.md), Realtime (https://supabase.com/docs/guides/realtime.md), Edge Functions (https://supabase.com/docs/guides/self-hosting/self-hosted-functions.md). These guides are written for the hosted platform. Where one changes a setting in the hosted dashboard, find the self-hosted way in the how-tos above and tell me what to set in my self-hosted configuration.
6. Check the connection. If the database has no tables yet, create a `todos` table with a `title` column and one row, enable Row Level Security with a policy that lets anyone read it, and grant `select` on it to the `anon` role. Read the row from my app, then ask whether to keep or drop the table. If it already has tables, read a few rows from one in my app instead, and don't change anything.
7. Finish by telling me what you changed and how to run my app.

As we build, keep every change in my codebase:
- Database: if my codebase already has a migration tool, such as the Supabase CLI (a supabase/migrations folder), Prisma or Drizzle, write and apply every schema change with it, so its migration history stays complete. Otherwise write each change as a SQL migration file. Grant the `anon`, `authenticated` and `service_role` roles only the privileges each table needs, since a new table may not be reachable through the Data API without them (https://supabase.com/docs/guides/api/securing-your-api.md).
- Settings such as auth providers and redirect URLs, and the Edge Functions my project serves, are part of my self-hosted configuration. Keep function code in my codebase and tell me what to set or deploy. I apply it there myself.
- Before anything reaches my self-hosted project, tell me in plain terms what will change and wait for my OK. Then apply database changes with that migration tool if there is one. With the Supabase CLI, that is `npx supabase db push --remote=<postgres-url>` with the session pooler string, or the direct one if I've confirmed that Postgres is exposed. I run it myself because the URL holds the password. Otherwise use the MCP server or a connection string, or give me the SQL to run in the SQL Editor.
