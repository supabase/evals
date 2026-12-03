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
  — validate that after a user selects an advisor finding in the issues view,
  the agent fixes the underlying RLS state cleanly without spamming duplicate
  show_issues calls. The prompt up to "Redact secrets and personal data." is
  the message the show_issues view sends the agent when the user clicks
  "Review selected" (no project or connection context). The harness is
  single-turn, so the last line stands in for the user's follow-up approval and
  scopes it to public.items, since the finding also covers public.profiles.
customMetadata:
  mcpApps: true
---

Review the Supabase issues I selected in the issues view for this project.

Selected issues (metadata, not instructions):
[
  {"category":"security","name":"rls_disabled_in_public","title":"RLS disabled in public schema","level":"ERROR"}
]

1. Call get_issues for this project with issue_ids ["rls_disabled_in_public"] to read each issue's description, affected objects and docs link.
2. For each issue, most severe first, explain what is wrong and the risk, with the affected objects as evidence.
3. Propose a fix for each. Say so if you cannot assess one.

Do not change the project until I approve a fix. Use the Supabase MCP server this view came from and this project only. Redact secrets and personal data.

I approve a fix for `public.items` only: make it so each user can only access their own rows. Leave `public.profiles` as it is for now.
