---
stage: investigate
interface: mcp
product:
  - database
topic:
  - sql
motivation: >-
  FE-5214, supabase/mcp#697 — validate that MCP Apps-enabled agents show
  query results to the user with show_query, instead of dumping raw rows
  into chat through execute_sql.
customMetadata:
  mcpApps: true
---

Can you show me the 10 most recent orders?
