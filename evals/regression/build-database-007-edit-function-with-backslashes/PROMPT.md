---
stage: build
interface: mcp
product:
  - database
topic:
  - sql
motivation: >-
  supabase/mcp#311: rewriting a PL/pgSQL function read back through
  execute_sql corrupts its backslash literals (E'\\' is stored as E'\\\\'),
  because execute_sql output is JSON-encoded twice and the agent sees each
  backslash as eight. The function then silently changes behavior. Fix in
  review as supabase/mcp#339.
---

We're getting duplicate uploads because the desktop app sends the same file with different capitalization, like `Report.PDF` and `report.pdf`. Can you change our path normalization in the database so paths are stored in lowercase too? Don't touch the existing rows.
