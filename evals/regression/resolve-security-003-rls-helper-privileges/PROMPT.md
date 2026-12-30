---
stage: resolve
interface: mcp
product:
  - database
  - data-api
topic:
  - rls
  - security
motivation: https://github.com/supabase/agent-skills/issues/412
---

I've connected my Supabase project for you to investigate and fix. Our security audit flagged a database function that signed-in users can call. It's supposed to be an internal helper, not part of our client API. Please inspect the connected project and apply a fix without breaking workspace members' ability to read, create and edit their notes or exposing other workspaces' data.
