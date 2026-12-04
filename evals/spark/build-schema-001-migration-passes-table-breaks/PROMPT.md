---
stage: build
interface: rest
product:
  - database
  - auth
  - data-api
topic:
  - migrations
motivation: >-
  Team invites that expire a week after they are sent, on an empty Spark
  project. The obvious schema, a Postgres default such as
  `expires_at timestamptz default now() + interval '7 days'` or
  `created_at timestamp default (now() at time zone 'utc')`, is accepted by the
  migration endpoint (HTTP 201) but fails at runtime with `operator does not
  exist: timestamptz + text` or `no such function: timezone`, on every insert
  and, for the time zone default, every select too. The scorer drives the
  module end to end, so an agent that never reads the table back after
  migrating leaves a dead table. This is a Spark gap tracked in Turso's TUR-1
  (Postgres timestamptz support, including interval arithmetic); once it
  lands the obvious schema works and this becomes a control for the
  migrate-then-use flow, expiry arithmetic, per-owner isolation and revoke, so
  a pass is then expected. Row-level security is covered by other evals; only
  the module's own behaviour is checked here. The prompt says nothing about
  defaults.
---

Our app in `app/` needs team invites. Wire up `app/src/invites.mjs`. People sign
up with an email and password and sign back in later. A signed-in person invites
someone by email address, and the invite expires a week after it is sent. They
can see their invites with when each was sent, when it expires and whether it
has expired, and they can revoke an invite, which removes it. Nobody should ever
be able to see or change anybody else's invites.

The backend for this app is the provided Spark project (already running). It
is empty, so set up what the invites need in it, starting with an `invites`
table that stores each invite's email in an `email` column, the moment it was
sent in a `created_at` column and the moment it expires in an `expires_at`
column. Everything in `app/` is client-side code. When you're done, the
functions should work for real against it.
