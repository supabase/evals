---
stage: build
interface: mcp
product: [database]
topic: [sql]
motivation: https://supabase.com/docs/guides/local-development/cli-workflows#step-3-create-your-schema
---

Let's build a shared counter in `apps/shared-counter` using Node and TypeScript on Supabase Compute like the Hello Compute example. The Supabase project is empty. Go ahead and set up the database there, but just write the Compute code locally. We’ll deploy it later. Everyone shares one count starting at zero, no login needed.

Let's start with the database and the two MCP tools, `show_counter` and `increment_counter`, before we add the UI. Walk me through what you're doing as we go.
