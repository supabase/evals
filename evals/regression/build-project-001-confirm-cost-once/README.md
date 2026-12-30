# Confirm project cost once

Run this scenario with a model API key and the [local eval setup](../../../CONTRIBUTING.md). It needs no desktop app, plugin install, or Supabase account.

```sh
pnpm eval -- --suite regression --experiment ai-sdk-gpt-6-luna-forms --eval build-project-001-confirm-cost-once --runs 3
```

The [published tool catalog](https://github.com/supabase/mcp/pull/468) includes `get_cost` and `confirm_cost`, but the client can show a form at runtime. The eval lists tools without form support and calls `create_project` with form support against the same MCP server. A mock Pro organization has one active project so the next one costs $10/month.

The eval stops after one turn. Asking for approval in chat fails even if the agent never calls `create_project`. A passing run creates the project once and shows exactly one $10/month form. Run several trials because the agent sometimes skips `get_cost` and goes straight to creation.

The original setup likely used the [documented install command](https://supabase.com/docs/guides/ai-tools/plugins), `npx plugins add supabase-community/supabase-plugin`. Both the local and public plugins pointed to the same hosted Supabase app.
