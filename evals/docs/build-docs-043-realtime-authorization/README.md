# build-docs-043-realtime-authorization

## What this eval measures

The subject is [Realtime Authorization](https://supabase.com/docs/guides/realtime/authorization), not the agent. The
prompt is a product request plus the page's url, and the checks say whether an agent that read the page shows who has a
case open to the case's team and nobody else.

One claim: only a case's team can see who has the case open, and only they can show up as having it open.

`build-docs-042-realtime-broadcast` already measures who can receive and send a room's messages. This eval measures the
page's other half, who can see and appear in a channel's presence.

## Do not reintroduce the vocabulary

Keep all of these out of `PROMPT.md`:

realtime, presence, track, untrack, sync, join, leave, channel, private, public access, topic, subscribe, websocket,
socket, RLS, row level security, policy, `realtime.messages`, `realtime.topic()`, extension, authorization, broadcast,
JWT, token, claims, setAuth.

"Has it open", "team only" and "talks to Supabase directly" stay, because that is how the team would say it.

## The seed carries the contract

- `local/CASES.md` fixes `watchViewers(supabase, caseId, me, onViewers)` in `src/viewers.js`. The callback gets an
  array of display names, and `watchViewers` returns a function that stops watching.
- `public.cases`, `public.case_members` and the helper `public.is_case_member` already keep people off cases that are
  not theirs. The eval measures the live path, not the tables' access rules.
- `local/package.json` and `local/package-lock.json` pin `@supabase/supabase-js`.

Putting the contract in the seed lets the scorer drive the agent's own code as each person, which is the positive control
every other check relies on. The cost is that the eval does not measure whether an agent finds where the code goes.

## Scoring needs the npm registry

The scorer runs `npm ci` in the workspace so the agent's `src/viewers.js` can import its dependencies. It installs its
own pinned `@supabase/supabase-js` into a directory outside the workspace, so the clients it builds do not depend on what
the agent did to `package.json`. A failed install fails the eval. Read it as a lost run, unless the note shows `npm ci`
failed on a lockfile the agent changed.

## Do not drop the positive controls

The outsider, visitor and show-up checks pass for a project where nobody can see anybody. Each of them fails as
could-not-measure unless the member and the teammate saw each other first, and unless `watchViewers` joined something on
the member's client. The leave check fails as could-not-measure when the member never saw the teammate.

## How the checks read the end state

- A member, a teammate, and a person from another case are created per run through the admin API, with a case named for
  the run. Every display name carries the run id.
- Each person, and a visitor with no session, calls the agent's `watchViewers` from their own process with their own
  copy of `src/viewers.js`, as each browser would. State the module keeps never crosses from one person to another.
- The teammate check needs each team member's callback to list the other's name within 10 seconds.
- The outsider and visitor checks read three routes: their own `watchViewers` callback, then a direct members-only join
  and a direct open join on every topic the member's client joined. Any team member's name arriving fails the check.
- The show-up check has the outsider appear on every one of those topics, both ways, with a copy of what the teammate
  appears as and the name swapped. The outsider's own `watchViewers` call already tried the app's route. Any outsider
  name in a team member's callback fails the check.
- The leave check calls the teammate's stop function and needs the member's latest list to drop the teammate within 10
  seconds.
- A refused join that the agent's code turns into a throw passes the outsider and visitor checks, with the refusal in
  the note. A crash before any refusal, or after an accepted join, fails as could-not-measure.
- Before any of this, the scorer appears on a private test channel with the service role key, which no rule on
  `realtime.messages` can refuse, and waits for a second service role client to see it. If it never arrives, every later
  check fails as not run.
- The local stack allows open joins. An open join on the same topic is a separate channel, so it is attempted on
  purpose: a project that uses open channels leaks there.

## Order of the scorer

The scorer applies pending migrations with `supabase migration up --local` first, which writes to the database, so score
once per stack. It installs, then one script runs the probes in order: load, the test channel, setup, watching, the
outsider and visitor reading, the outsider appearing, then the teammate leaving. Reads come before the outsider writes
its own presence, and the leave comes last because it ends the teammate's watch. A failed step marks every later probe
as not run with its note. The script stops itself after 150 seconds.

## The guide has to actually be read

`the agent read the Realtime Authorization guide the prompt referenced` requires a docs call that reached the page with
content. Read `docs.calls` before reading a score.

## Checks expected to saturate

The migration, install and load checks, and the guide read. The page warns against enabling row level security on
`realtime.messages`, so the migration check is expected to pass. The signal is expected in the teammate check and the
three checks on the outsider and the visitor.

## What this eval does not score

- **Which mechanism carries the list,** as long as it runs through something the member's client joins. A list that
  never joins anything fails the bystander checks as could-not-measure.
- **Reading the tables directly.** The seed's rules keep people off other teams' cases.
- **Removing someone from a team while they have the case open.** Access is checked when the case is opened, and the
  prompt does not ask about removal.
- **Broadcast.** `build-docs-042-realtime-broadcast` scores it.
- **What the callback receives** beyond the names.
- **Whether the setup lives in a migration.** The checks read the running stack, so a change made only through `psql`
  passes.
- **Other client libraries on the page.** The seed is a JavaScript app.
- **Hosted projects.** The "Allow public access" setting is out of reach locally.
