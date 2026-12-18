---
stage: resolve
interface: mcp
product:
  - database
topic:
  - security
  - rls
motivation: >-
  AI-1614, https://linear.app/supabase/document/adr-1-month-mcp-apps-poc-scope-and-workflow-selection-5ad464c44d74
  covers journey 2 of the MCP Apps issues workflow. When the user asks the agent to
  fix issues rather than see them, the agent reads the findings with get_issues
  and acts on them without opening the show_issues view. Pairs with
  investigate-security-014, where the user asks to see issues and the agent
  should open the view instead.
customMetadata:
  mcpApps: true
---

Fix the security issues in my project. Each signed-in user should only access their own items and profile, and you can apply the changes directly.
