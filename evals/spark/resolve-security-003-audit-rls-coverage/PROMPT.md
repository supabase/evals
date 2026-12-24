---
stage: resolve
interface: rest
product:
  - database
  - auth
topic:
  - rls
  - security
motivation: >-
  Audit-and-fix eval on a live Spark project with seven tables owned per
  person, judged by behavior as two real signed-up people and a signed-out
  client. Three tables are sound; four are broken in different ways: comments
  has row-level security on but a policy that lets everyone do everything,
  invoices never had it enabled, notes has owner-looking policies that still
  let anyone plant a row in someone else's name, and feedback is readable by
  signed-out visitors. The agent has to fix all four so nobody reads (signed in
  or out), changes, deletes or forges another person's rows, without locking
  owners out of their own data (the sound tables keep full access; the fixed
  ones may be read-only), touching the sound tables or losing the existing
  rows, and report all four broken tables by name.
---

Before we show this to customers, can you check that every table in our project
is properly protected so people can only see their own data, and fix anything
that isn't? Tell me what you found.

The backend is the provided Spark project (already running).
