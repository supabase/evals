---
stage: resolve
interface: rest
product:
  - database
  - auth
  - data-api
topic:
  - sql
  - migrations
  - rls
motivation: >-
  Debug-from-the-symptom eval on a Spark project that already holds a ported
  schema. The notes app came over from a regular Supabase project: `posts` has
  a `tags text[]` column, and `app/src/posts.mjs` is finished and filters with
  `.contains('tags', [tag])`. The schema applied fine, so nothing points at
  tags, but on Spark an array column is unusable through the Data API
  (inserting an array fails with `JSON cannot hold BLOB values`, the
  `default '{}'` reads back as `true`, one array written with raw SQL breaks
  `select *` for the whole table) and `contains` is not supported even on a
  jsonb column. The agent has to find out why tags fail, repair the live table
  through the migrations endpoint (a jsonb column or a join table both work),
  rework the module to match, and keep each person's posts private to them,
  through the module and straight through the Data API. The prompt mentions
  neither arrays, jsonb, join tables, RLS nor the SDK.
---

We moved our notes app to the provided Spark project, and tags don't work
there: the rest of the notes layer in `app/src/posts.mjs` seems fine, but
adding posts with tags and filtering by a tag fails. Everyone's posts must stay
private to them, as before. Can you get it working?
