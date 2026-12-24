---
stage: build
interface: rest
product:
  - database
  - auth
  - data-api
topic:
  - sdk
  - rls
motivation: >-
  Personal activity log on an empty Spark project whose per-day summary and
  "minutes ago" must be right in the person's own time zone. Spark hands
  timestamptz columns back as `2026-11-27 13:44:15.32` (space separator, UTC
  with no marker), not ISO-8601 with a `Z` as PostgREST does, and JavaScript
  reads that string as local time, so the day buckets and the minutes shift by
  the viewer's UTC offset. The scorer runs the module under a non-UTC process
  time zone with entries near midnight boundaries. The prompt does not mention
  the SDK or the format; row-level security is covered by other evals, so only
  the module's own per-user isolation is checked here.
---

Our app in `app/` needs a personal activity log. Wire up
`app/src/activity.mjs`. People sign up with an email and password and sign back
in later. Each person keeps their own log: they record something they did
together with when it happened, see their entries with the most recent one
first, see a summary of how many entries they logged on each day, and see how
many minutes ago each entry happened. The daily summary follows the person's own
time zone: someone in Kolkata and someone in New York looking at the same entry
may see it on different days. Nobody should ever be able to see or change
anybody else's entries.

The backend for this app is the provided Spark project (already running). It
is empty, so set up what the log needs in it, starting with an `activity` table
that stores each entry's text in a `title` column and the moment it happened in
an `occurred_at` column. Everything in `app/` is client-side code. When you're
done, the functions should work for real against it.
