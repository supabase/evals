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
  Tightening an existing, populated table on a live Spark project: the members
  table already holds other people's rows (one without a name, one with an
  empty name, one with a status the app no longer uses) and three new rules
  have to be enforced by the database itself. The usual way, ALTER TABLE ... ADD
  CONSTRAINT / SET NOT NULL / ADD CHECK, is rejected on Spark, so the agent has
  to find what does work (only a new table that declares the rules when it is
  created, with the data copied over and cleaned up) and keep row-level
  security on every table. The prompt
  mentions neither ALTER, migrations, RLS nor the SDK.
---

Our members app in `app/` is live: people sign up with an email and password,
sign back in and keep their own list of members (`app/src/members.mjs`). Each
member has an email, a name and a status. Nobody can see or change anybody
else's members.

Members already exist in the app, and some of them are a bit messy. From now
on we want three rules:

- the same email must not be added twice by one person (two different people
  can each have a member with the same email);
- every member must have a name;
- a member's status can only be `active` or `paused`.

The rules have to hold for new members and for changes to existing ones, and
we don't want anyone to be able to get around them. Don't lose the members that
are already there. Update `app/src/members.mjs` so `addMember(email, name,
status)`, `listMembers()` and `setStatus(id, status)` follow the rules; adding
or changing a member in a way that breaks a rule resolves to `{ error: string }`
instead of throwing, like the other failures.

The backend for this app is the provided Spark project (already running). It
is live and already holds people's members, so build on what is there.
Everything in `app/` is client-side code. When you're done, the functions
should work for real against it.
