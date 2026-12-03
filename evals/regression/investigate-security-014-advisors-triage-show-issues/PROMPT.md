---
stage: investigate
interface: mcp
product:
  - database
topic:
  - security
  - rls
motivation: >-
  AI-1614, https://linear.app/supabase/document/adr-1-month-mcp-apps-poc-scope-and-workflow-selection-5ad464c44d74
  — validate that MCP Apps-enabled agents surface project
  advisor findings via show_issues instead of dumping raw get_advisors or
  get_issues output into chat.
customMetadata:
  mcpApps: true
---

Can you check if there are any security or performance issues on my project?
