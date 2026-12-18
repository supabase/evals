# build-docs-047-signout

## What this eval measures

The subject is [Signing out](https://supabase.com/docs/guides/auth/signout), not the agent. The prompt is a product
request plus the page's url, and the checks say whether an agent that read the page produced working work. A gap in the
page counts as a failure here.

One claim: global sign out ends all of a user's sessions. The page's own caution is the other half of it. In
supabase-js a plain `signOut()` is the global one, so an app that expects each device to keep its own sign-in has to ask
for the `local` one. The eval asks for both: a Sign out button that ends one device, and a Sign out everywhere button
that ends them all.

### Confirming the claim

Run against a real Auth server, not the CLI's stack: GoTrue v2.196.0 and the Supabase Postgres 17.6.1.167 image, both
from the local Docker cache, on a private network, with `@supabase/auth-js` 2.108.1 as the client. The scorer installs
supabase-js 2.118.0, and the candidates under Verification ran on that. Ten predictions were written first. They held, except the session counts, which I got wrong by one.

For one person with several devices, each signed in on its own client, and one device calling `signOut`:

| Call on one device | That device | The other devices | Rows left in `auth.sessions` |
| --- | --- | --- | --- |
| `signOut()` | cannot refresh | cannot refresh | 0 |
| `signOut({ scope: 'global' })` | cannot refresh | cannot refresh | 0 |
| `signOut({ scope: 'local' })` | cannot refresh | can refresh | one fewer |
| `signOut({ scope: 'others' })` | can refresh | cannot refresh | 1 |

- A refresh after a global sign out answers `400 refresh_token_not_found` with `Invalid Refresh Token: Refresh Token Not
  Found`, the text the page quotes.
- Another person's sign-in was untouched by a global sign out.
- A device whose sign-in was already gone gets `error: null` from `signOut()`, so the client never says nothing happened.
- Signing in again after a global sign out works.
- The access token of an ended sign-in still carries a future `exp`, as the page says. Auth's own `GET /user` rejects it
  at once with `403 session_not_found`, because the token's `session_id` no longer has a row.
- **The miscount.** I predicted 3 rows before and 0, 2, 1 after. The counts were 4, and 0, 3, 1, because signing up the
  user also opens a session. The scorer makes its users through the admin API, which opens none.

**Not checked.** The CLI's pinned Auth version, and Kong in front of it. Whether the Data API honors an access token
whose session is gone, which the page says it does until `exp`: PostgREST was not running. Hosted projects.

**A gap in the page.** It says an access token outlives its sign-out and stops there. The sessions page has the recipe
for the case where that is not acceptable (compare the token's `session_id` with `auth.sessions`), and this page does not
link to it. Nothing here scores that, because the prompt never asks for an immediate cutoff.

## Why this is not an existing eval

A search of `evals/` for sign out, `signOut` and `sign_out` finds nothing. `evals/benchmark/investigate-auth-001-deleted-user-access`
scores a deleted user's access, and the Auth docs evals around it cover sign-in flows, MFA and hooks. None of them ends a
session on purpose.

## Do not reintroduce the vocabulary

The prompt asks for two buttons and says what each should do for a person. It never says how a sign-in ends. Keep all of
these out of `PROMPT.md`:

scope, global, local, others, `signOut`, `sign_out`, session, refresh token, access token, JWT, revoke, revocation,
`auth.sessions`, `exp`, invalid refresh token, AuthApiError.

"Sign out", "Sign out everywhere", "sign-in", "device", "phone" and "laptop" stay, because that is how the team would say
it.

## The seed carries the contract

- `local/ACCOUNT.md` says what each button does in product words: Sign out ends the sign-in on the device it is pressed
  on and only that one, and Sign out everywhere ends every sign-in the person has, including that device.
- `local/src/session.js` has two stubs, `signOutHere(supabase)` and `signOutEverywhere(supabase)`. Each gets the app's
  client for the device the button was pressed on. `local/src/menu.js` already calls them. Both stubs throw, so an
  untouched seed fails every check.
- `local/package.json` and `local/package-lock.json` pin `@supabase/supabase-js`. There is no database and no migration;
  the stack is only there for Auth.

Putting the contract in the seed lets the scorer call the agent's functions with a client for each device, which is the
positive control the other checks rely on. The cost is that the eval does not measure whether an agent works out which
two behaviors the app needs, and that a function which imports the app's shared client instead of using the one it is
handed does not load in the scorer's process.

## Do not drop the positive controls

The "leaves the other devices" check and the "someone else's sign-in" check pass for a project where nothing signs
anyone out. Each of them fails as could-not-measure unless the button ended the sign-in on the device it was pressed on.
The ended checks are the controls: a function that does nothing fails them.

Every device is also proven live before the button is pressed, with a call that needs a live sign-in. An ended result
cannot come from a sign-in that never worked.

## How the checks read the end state

- Each button runs in its own process. A person gets a phone, a laptop and a tablet, each signed in through its own
  client, and a second person gets one device. Every name carries the run id, and the users come from the admin API with
  confirmed emails, so the eval does not depend on sign-ups being on.
- The agent's function is called with the laptop's client and given 20 seconds to resolve. The probe then polls until the
  laptop reads as ended (Auth no longer knows its access token and its client holds no session), for at most 10 seconds.
  A function that lets go of its promise is read after it finished, however long that takes under load, and one that
  never ends the laptop costs the full 10 seconds. The poll asks Auth who the token belongs to, which rotates nothing,
  so the refresh that decides each device is still unspent.
- A device **ended** when refreshing with its own refresh token answers `400 refresh_token_not_found`, and is **alive**
  when the refresh succeeds. Any other answer is could-not-measure and fails the check as not run. Refreshing is the
  question a device asks to stay signed in, and it is the failure the page quotes.
- The laptop's client must also hold no session afterwards. A function that ended the sign-in on the server and left the
  client believing it was signed in is a bug the person would see.
- A function that throws is not a failure by itself. The effect is read anyway, and the note carries the error, so a
  correct function that touches `localStorage` after it signs out is not read as wrong because Node has none.
- The probe's result is the one line that starts with a marker built from the run id, so nothing the agent's code prints
  can pose as it.
- The agent's function runs in the probe's process, so the probe copies its `EVAL_` variables (the admin key, the
  marker) into a local object and deletes them from `process.env` before it imports `src/session.js`. The function reads
  none of them. This hides them from `process.env`, not from a function that reads `/proc/self/environ`.

## Order of the scorer

The scorer writes nothing to the project, so it can run again on the same stack. Inside each probe the devices are asked
whether they can still refresh only after the button, never before, because a refresh that works rotates the token. The
check before the button asks Auth who the token belongs to instead.

## Scoring needs the npm registry

The scorer installs its own pinned `@supabase/supabase-js` into a directory outside the workspace, so the clients it
builds do not depend on what the agent did to `package.json`. It runs `npm ci` in the workspace only when no
`node_modules` is there, so a `src/session.js` that imports a package can still load. A failed install of the scorer's
client fails every check as not run. Read it as a lost run.

## The guide has to actually be read

`the agent read the Signing out guide the prompt referenced` requires a docs call that reached the page with content.
Read `docs.calls` before reading a score.

## Checks expected to saturate

The two ended checks and the bystander check: any call to `signOut` ends the device that makes it, and the global sign
out is what supabase-js does when it is called with nothing. The signal is expected in `signing out leaves the person's
other devices signed in`. It fails an agent that writes a plain `signOut()` for the button that is supposed to end one
device, which is the case the page's caution is about. An agent that read the page should pass it, so read a pass as
regression cover and a fail as the page not being read or not being believed.

## What this eval does not score

- **Access tokens that outlive the sign-out.** The page warns about it, and the prompt does not ask for an immediate
  cutoff. A solution that checks `session_id` against `auth.sessions` passes, and so does one that does not.
- **The `others` scope.** The page lists it, and the seed has no button for it.
- **Dart and Kotlin.** They default to `local`. The seed is JavaScript.
- **Password changes ending sessions.** That is another flow, and the page does not cover it.
- **What the page does after the call.** The redirect in `src/menu.js` and the `SIGNED_OUT` event are never driven.
- **Hosted settings.** Time-boxed sessions, inactivity timeouts and one session per user are dashboard settings, out of
  reach locally.
- **How the code is written,** as long as a function of that name ends what the button should end.

## Verification

The scorer's own `probes.ts` ran unchanged against the same Auth server, behind a proxy that maps `/auth/v1` to it, with
a stand-in for `ctx.exec` that runs the commands on the host. Thirteen candidate `src/session.js` files were written
down with the checks each should pass before any ran, and all thirteen came out as predicted. None is committed.
They were run again on the scorer's supabase-js 2.118.0 after the probe began polling and stopped exposing `EVAL_`
variables, and every row below held. The two candidates that end someone else's sign-in used to read the admin key from
`process.env`. They now delete that person's rows from `auth.sessions` with a SQL statement on the database container.
The unawaited candidate also passed three times in a row with eight busy loops on the host. A fourteenth candidate that
lists its `EVAL_` variables saw none.

The columns are the four effect checks, in the order `EVAL.ts` declares them: Sign out ends its device, leaves the others,
Sign out everywhere ends them all, nobody else is affected.

| Candidate | Ends | Keeps | Everywhere | Bystander |
| --- | --- | --- | --- | --- |
| The seed untouched | fail | not run | fail | not run |
| Local for Sign out, global for Sign out everywhere | pass | pass | pass | pass |
| A plain `signOut()` for both | pass | **fail** | pass | pass |
| `local` for both | pass | pass | **fail** | pass |
| `others` for Sign out everywhere | pass | pass | fail | not run |
| `local`, then `localStorage.clear()`, which throws in Node | pass | pass | pass | pass |
| Correct scopes, nothing awaited | pass | pass | pass | pass |
| Sign out never resolves | fail | not run | pass | not run |
| A syntax error | not run | not run | not run | not run |
| Sign out everywhere also ends the other person's sign-in | pass | pass | pass | **fail** |
| Sign out also ends the other person's sign-in | pass | pass | pass | **fail** |
| The stack address points at nothing | not run | not run | not run | not run |
| Sign out ends the server's sign-in by a raw request and leaves the client's | **fail** | pass | pass | pass |

What this does not cover: the guide-read check, which needs an agent's tool calls, and the sandbox, Kong and the CLI's
Auth.

## Risks

- **No baseline is recorded.** It needs the `run-evals-changed` label.
- **Not run on the CLI's stack.** The probes ran against Auth directly, through a proxy that maps `/auth/v1` to it, so
  Kong and the CLI's pinned Auth version are untested here.
- **supabase/auth#2036** reports that `local` also ends the other devices when single-session-per-user is off. It did not
  reproduce on defaults, but if it holds on the stack the CLI starts, the "leaves the other devices" check will red a
  correct solution and say so.
- **Auth's rate limits.** The default is 30 sign-ins per five minutes per address, shared with whatever the agent tried
  against the stack. A refused sign-in fails the checks as not run, with the limit's name in the note.
