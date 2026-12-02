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

Our security audit flagged a database function that signed-in users can call. It's supposed to be an internal helper, not part of our client API. Can you fix that without breaking workspace members' ability to read, create and edit their notes or exposing other workspaces' data?
