---
stage: resolve
interface: rest
product:
  - database
  - auth
topic:
  - migrations
  - rls
motivation: >-
  Debug-from-the-error eval on an empty Spark project. The bookmarks app ships a
  Postgres-style migration (db/001_init.sql) and a script that applies it
  through Spark's migrations endpoint, and it fails: the file uses an extension,
  an enum type, FORCE ROW LEVEL SECURITY and a subquery in a policy, none of
  which Spark accepts. The agent has to read the errors, rework the schema and
  policies so they work on Spark without weakening who can see what, and keep
  the migration's sharing feature (bookmarks shared with specific people)
  working: dropping the recipient-read policy no longer passes. How sharing is
  stored is the agent's call. The prompt names none of the limits.
---

I'm trying to set up the backend for the bookmarks app in `app/` on the provided
Spark project, but `node app/db/apply.mjs` fails. Can you get it working? Use your own judgement.
