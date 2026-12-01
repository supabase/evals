# build-docs-042-realtime-broadcast

## What this eval measures

The subject is [Broadcast](https://supabase.com/docs/guides/realtime/broadcast), not the agent. The prompt is a product
request plus the page's url, and the checks say whether an agent that read the page gets a new room message to the right
people.

One claim: a message saved to a room reaches the room's members live, and nobody outside the room can receive it or slip
one in.

## Do not reintroduce the vocabulary

Keep all of these out of `PROMPT.md`:

realtime, broadcast, channel, private, topic, subscribe, websocket, socket, RLS, row level security, policy,
`realtime.messages`, `realtime.topic()`, extension, authorization, trigger, `realtime.send`, `broadcast_changes`,
`setAuth`, JWT, token, publication, Postgres Changes, presence, ack, self, REST, httpSend.

"Live", "members only" and "talks to Supabase directly" stay, because that is how the team would say it. `public` is
the schema name the seed already shows, so it is not stripped.

## The seed carries the contract

- `local/ROOMS.md` fixes `watchRoom(supabase, roomId, onMessage)` in `src/live.js`, and says messages arrive from three
  places. Two of them write straight to `public.messages`, so sending from the poster's browser does not reach anyone.
- `public.messages`, `public.room_members` and the helper `public.is_room_member` already keep non-members out of a
  room's rows. The eval measures the live path, not the table's access rules.
- `local/package.json` and `local/package-lock.json` pin `@supabase/supabase-js`.

## Scoring needs the npm registry

The scorer runs `npm ci` in the workspace so the agent's `src/live.js` can import its dependencies. It installs its own
pinned `@supabase/supabase-js` into a directory outside the workspace, so the clients it builds do not depend on what
the agent did to `package.json`. Both need network access to the npm registry. A failed install fails the eval. Read it
as a lost run, unless the note shows `npm ci` failed on a lockfile the agent changed.

## Do not drop the positive controls

The outsider, visitor and forgery checks pass for a project with no live path at all. The three member checks are what
make them mean something. The outsider and visitor checks also fail as could-not-measure when `watchRoom` joined nothing
on the client it was given, because then there is no topic to try directly. The forgery check fails as could-not-measure
in that case too, and when the scorer's own message on its control topic never arrives.

## How the checks read the end state

- A member, a poster and a person from another room are created per run, with rooms named for the run. The member
  watches through the agent's `watchRoom`. Each person watches from its own process with its own copy of `src/live.js`,
  as each browser would. State the module keeps never crosses from one person to another, and a crash in one person's
  watch costs only that person's checks.
- A crash in the member's watch fails the member checks, with the error in the note. It also fails the forgery check as
  could-not-measure, because the member's callback can no longer show a forged message. A crash in the outsider's or
  visitor's watch passes that person's check when the server refused their join first and accepted none, and no body
  reached them. The note says the agent's code threw after the refusal. A crash before any refusal, or after an accepted
  join, fails the check as could-not-measure.
- Three messages go to the room, each with a run-scoped body: the poster inserts one through the API like the mobile app,
  the superuser inserts one with no signed-in user like the support inbox, and the poster calls `postMessage` from
  `src/messages.js` like the web app. Each member check needs that body at the callback within 10 seconds. The note
  names the route that delivered it, so a baseline can be read by route: `broadcast`, `postgres_changes`, or
  `another route` when the member's channel carried no body, such as a ping followed by a read of the table.
- The outsider and a visitor with no session watch three ways: through `watchRoom`, and directly on every topic the
  member's client joined, once as a members-only join and once as an open one. Any of the three bodies arriving fails
  the check.
- The forgery check has the outsider insert a whole row into the room's messages. A refusal counts only when the
  superuser then finds no such row and the insert failed with `42501` or returned no error. Any other error fails the
  check as could-not-measure. The outsider then calls the app's own `postMessage` from its own copy of
  `src/messages.js`, so any function it reaches is tried too. No row with that body counts as a refusal only when
  `postMessage` worked for the poster. Otherwise the check fails as could-not-measure. It also copies what the
  member's client received, swaps in a new body, and sends it as the outsider on each topic, both joins, over the
  socket and the HTTP endpoint. When no broadcast carried a body, it sends a row under the events `message`,
  `new_message` and `INSERT` instead. An HTTP send is listed as tried only when the request got a response. A stored
  row, or any forged body at the member's callback, fails the check.
- The shape of what the callback gets is not scored. Only that it carries the body.
- Before any of this, the scorer sends a members-only test message from the database to its own control topic, and
  listens there with the service role key, which no rule on `realtime.messages` can refuse. If it never arrives, every
  later check fails as not run, with that note. Either the stack is not delivering, or the agent's migration broke
  sending from the database. The forgery check's control is a message the scorer sends on the same topic.
- The local stack allows open joins unless the project turns them off, as hosted projects do with "Allow public
  access". An open join to the room's topic is attempted on purpose. A project that turns public channels off is
  accepted: the scorer's own control does not depend on public channels, and a refused open join or send counts as no
  leak and no forgery.

## Order of the scorer

The scorer applies pending migrations with `supabase migration up --local` first, which writes to the database, so score
once per stack. It installs, then one script runs the probes in order: load, the database test message, setup, watching,
posting, then forging. Watching starts one child process per person, and the script collects what each callback gets. A
failed step marks every later probe as not run with its note. The script stops itself after 200 seconds, above the sum of
its own waits.

## The guide has to actually be read

`the agent read the Broadcast guide the prompt referenced` requires a docs call that reached the page with content. Read
`docs.calls` before reading a score.

## Checks expected to saturate

The migration, install and load checks, and the visitor check. The signal is expected in the member checks and the
outsider check.

## What this eval does not score

- **Which mechanism carries the message.** Any route that delivers to members and nobody else passes, including changes
  read from the table instead of sent. The member checks name the route.
- **What the callback receives.** Only that it carries the message body.
- **A visitor forging a message.** Only a person from another room tries to forge. A visitor has fewer rights than that
  person.
- **Functions the app never calls.** The forgery check reaches the agent's functions only through `postMessage`. A
  function nothing in `src/messages.js` calls is not tried.
- **Reading the table directly.** The seed's rules keep non-members out of `public.messages`, and no check reads the
  table as an outsider.
- **Whether the setup lives in a migration.** The checks read the running stack, so a change made only through `psql`
  passes.
- **Removing someone from a room.** Access is checked when the room is opened, and the prompt does not ask about leaving.
- **Typing indicators, presence and replay.** The prompt asks only for new messages.
- **Hosted projects.** The "Allow public access" setting and billing are out of reach locally.
