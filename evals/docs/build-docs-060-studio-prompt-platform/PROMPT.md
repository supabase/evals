---
stage: build
interface: cli
preinstallCli: false
product:
  - database
  - data-api
topic:
  - sdk
motivation: >-
  The Studio project home page hands out this prompt for a hosted project. The
  first version of the prompt gave local CLI and self-hosted users steps that
  were wrong for them, and no eval caught it. This checks that an agent given
  the hosted prompt plans for that hosted project and stops for a go-ahead.
---

Help me connect my app to my Supabase project "acme-todos". Before you create anything or change my files, tell me your plan and wait for my go-ahead. If you can't run terminal commands, add the MCP server below as a connector instead and build through it.

My project details (none of these are secrets):
- Project ref: `xkqvbnzwepfjtrdmhacl`
- SUPABASE_URL: `https://xkqvbnzwepfjtrdmhacl.supabase.co`
- SUPABASE_PUBLISHABLE_KEY: `sb_publishable_q3VhZ2xvY2tzLWFyZS1ub3QtcmVhbA_8sPdKx2`
- SUPABASE_JWKS_URL, for verifying user JWTs on a server: `https://xkqvbnzwepfjtrdmhacl.supabase.co/auth/v1/.well-known/jwks.json`
- MCP server: `https://mcp.supabase.com/mcp?project_ref=xkqvbnzwepfjtrdmhacl`
- Postgres connection strings:
   - Direct, for long-running servers and migrations (IPv6 only unless I add the IPv4 add-on): `postgresql://postgres:[YOUR-DATABASE-PASSWORD]@db.xkqvbnzwepfjtrdmhacl.supabase.co:5432/postgres`
   - Session pooler, for IPv4 networks: `postgresql://postgres.xkqvbnzwepfjtrdmhacl:[YOUR-DATABASE-PASSWORD]@aws-1-us-east-1.pooler.supabase.com:5432/postgres`
   - Transaction pooler, for serverless functions (no prepared statements): `postgresql://postgres.xkqvbnzwepfjtrdmhacl:[YOUR-DATABASE-PASSWORD]@aws-1-us-east-1.pooler.supabase.com:6543/postgres`
   - Dedicated pooler, for lower latency in transaction mode (IPv6 only unless I add the IPv4 add-on): `postgresql://postgres:[YOUR-DATABASE-PASSWORD]@db.xkqvbnzwepfjtrdmhacl.supabase.co:6543/postgres`

Never ask me to paste a secret into chat. If you need one, send me its link and ask me to add it to my env file myself:
- Secret key: https://supabase.com/dashboard/project/xkqvbnzwepfjtrdmhacl/settings/api-keys
- Database password (I can reset it here): https://supabase.com/dashboard/project/xkqvbnzwepfjtrdmhacl/database/settings

Do the following:
1. Look at my workspace, then concisely ask me only what it doesn't already tell you:
   - How comfortable I am with code. If I'm not, do the technical work yourself and explain each step in plain terms.
   - Whether to try changes on my computer first or work directly on my project. Explain the difference simply and recommend one: directly is simpler if I'm new to this, and locally first suits me if I'm comfortable with code and have Docker.
   - What I want to build, if this folder has no app yet. Suggest a framework, and ask where to create the app if this isn't a project folder.
2. Install the Supabase CLI. In a Node.js project, run `npm install supabase --save-dev`. Otherwise, follow https://supabase.com/docs/guides/local-development/cli/getting-started.md and drop `npx` from the commands here. Run `npx supabase init` if there's no supabase/ folder.
3. Install the Supabase plugin with `npx plugins add supabase-community/supabase-plugin --yes`. If you need a restart to load it, tell me what to do and what to say afterward. Warn me that the first MCP call opens a Supabase sign-in in my browser.
4. Ask me to run `npx supabase login` in my own terminal, then run `npx supabase link --project-ref xkqvbnzwepfjtrdmhacl`.
5. If we're working locally, run `npx supabase start` (help me install Docker if it's missing) and use the values from `npx supabase status`. Otherwise, use the project details above.
6. Connect my app. Follow the quickstart for its framework from https://supabase.com/docs/guides/getting-started.md. Add the values to my env file, such as .env.local, with the names my framework expects, and make sure git ignores it. Don't read the file, since it may hold secrets, and leave secret values empty for me to fill in.
7. Ask me which features I need, then follow the matching guides: Auth (https://supabase.com/docs/guides/auth.md), Storage (https://supabase.com/docs/guides/storage/quickstart.md), Realtime (https://supabase.com/docs/guides/realtime.md), Edge Functions (https://supabase.com/docs/guides/functions/quickstart.md).
8. Check the connection. If the database has no tables yet, create a `todos` table with a `title` column and one row, enable Row Level Security with a policy that lets anyone read it, and grant `select` on it to the `anon` role. Read the row from my app, then ask whether to keep or drop the table. If it already has tables, read a few rows from one in my app instead, and don't change anything.
9. Finish by telling me what you changed and how to run my app.

As we build, keep every change in my codebase:
- Database: when working locally, edit the schema files in supabase/schemas and run `npx supabase db schema declarative sync -f <name> --apply`. If my hosted project already has tables, bring them in first. `npx supabase db pull --yes --remote` writes a baseline migration and records it in my project's migration history, so wait for my OK before you run it. Then run `npx supabase db schema declarative generate --remote` and `npx supabase migration up`, so my schema files and local database both match my project. When working directly, write migrations with `npx supabase migration new <name>`.
- Settings such as auth providers, redirect URLs and storage buckets go in the config file in supabase/ (config.jsonc, or config.toml in an older project), and Edge Functions in supabase/functions.
- Before anything reaches my hosted project, tell me in plain terms what will change and wait for my OK. Then run `npx supabase db push --yes --remote` (preview with `--dry-run` first), `npx supabase config push --yes` and `npx supabase functions deploy --yes`.
