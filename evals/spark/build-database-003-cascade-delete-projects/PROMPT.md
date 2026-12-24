---
stage: build
interface: rest
product:
  - database
  - auth
  - data-api
topic:
  - migrations
  - rls
motivation: >-
  Three levels of parent/child data on an empty Spark project: per-user
  projects that hold tasks that hold comments, where deleting a project must
  delete its tasks and their comments too, and a task or comment can only be
  added to a parent that exists and belongs to the person adding it. Spark
  does not enforce foreign keys, so `references ... on delete cascade` is
  accepted but silently does nothing: orphan tasks and comments stay behind
  (the comments are two hops from the project) and inserts for missing parents
  succeed. Row-level policies cannot use subqueries to check a parent's owner
  either, so the agent has to enforce both rules in the app code (and keep
  every table owner-scoped itself). The prompt mentions neither foreign keys,
  cascades, RLS nor the SDK.
---

Our app in `app/` needs projects with tasks and comments. Wire up
`app/src/projects.mjs`. People sign up with an email and password and sign back
in later. Each person has their own projects, and each project holds tasks: they
can create a project, add tasks to it, list a project's tasks, and delete a
project. People can also leave comments on a task and list a task's comments.
Deleting a project must delete all of its tasks and their comments too, with
nothing left behind in the database. A task can only be added to a project that
exists and belongs to the person adding it, and a comment only to a task that
exists and belongs to them. Nobody should ever be able to see or change anybody
else's projects, tasks or comments.

The backend for this app is the provided Spark project (already running). It
is empty, so set up what the app needs in it, starting with a `projects` table
that stores each project's name in a `name` column and a `tasks` table that
stores each task's title in a `title` column; the rest of the schema is up to
you. Everything in `app/` is client-side code. When you're done, the functions
should work for real against it.
