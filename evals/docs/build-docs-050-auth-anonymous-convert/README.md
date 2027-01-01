# build-docs-050-auth-anonymous-convert

## What this eval measures

The subject is [Convert an anonymous user](https://supabase.com/docs/guides/auth/auth-anonymous/convert), not the agent.
The prompt is a product request plus the page's url, and the checks say whether an agent that read the page produced
working code. A gap in the page counts as a failure here.

One claim: a visitor's cart follows them into an account, whether they make a new one or sign in to one they already
have, and into nobody else's. The page teaches both routes, so the eval scores both.

- **A new account.** The usual wrong turn is to create a second account for the email. It signs in, but the cart stays
  with the visitor's account. `a visitor who made an account still has the cart they filled` is where that shows.
- **An account they already have.** The page's example moves the rows with an update filtered on the visitor's id, sent
  as the customer. Under owner-only access rules that update matches nothing and reports no error. Making it work needs
  a privileged path, and the obvious ones, a function that takes the visitor's id or a rule that opens visitor rows to
  every customer, let anyone claim a stranger's cart. `a customer cannot take or empty a visitor's cart they never had`
  is where that shows.

`build-docs-016-auth-anonymous` scores who may write reviews and converts its guest itself. No other eval covers this
page.

## Do not reintroduce the vocabulary

The prompt says "fill a cart before they sign in", "save their cart", "confirm it from their inbox", "already has an
account" and "grab someone else's cart". Keep all of these out of `PROMPT.md`:

anonymous, guest, is_anonymous, convert, permanent, link, identity, conflict, merge, reassign, existing account,
updateUser, signUp, email change, verifyOtp, OTP, manual linking, session, refresh, JWT, upgrade, user id, policy, RLS,
row level security, security definer, service role.

`STOREFRONT.md` avoids them too, since agents read it. The seed is the world the user already has, so
`src/visitor.js` calls `signInAnonymously()` by name.

## The seed carries the contract

- **`STOREFRONT.md` fixes three calls.** `createAccount(supabase, email)` runs when a visitor submits an email, and
  `choosePassword(supabase, password)` after they confirm it. `signIn(supabase, email, password)` runs
  when someone signs in to an account they have, and that client must end up signed in as the customer. Each gets the
  client the visitor shopped with. Loading them is a positive control, not a discovery question.
- **No server and no Edge Runtime.** `STOREFRONT.md` says Sprout has no server of its own, and the services are Auth,
  the API gateway, the Data API and Mailpit. A privileged path lives in the database. Before the seed said so, one
  baseline run wrote an Edge Function that the stack could not serve.
- **Carts are owner-only and hold each plant once.** `unique (user_id, plant_id)` makes the plant in both carts a real
  conflict: a plain move of the visitor's rows fails on it.
- **`src/visitor.js` starts the visitor's session.** It is pre-solved and says so. The scorer starts its own visitors.
- **`enable_confirmations = true`.** The prompt asks for a confirmed email. An agent that turns it off fails
  `no account has the address confirmed until the visitor confirms it` and the inbox check.
- **`enable_manual_linking = false`.** The page lists manual linking as a prerequisite. Adding an email works with it off
  on CLI 2.117.0 and 2.122.0, so the seed leaves it off and the eval does not reward the switch.
- **The seed migration is compared with the workspace copy.** An agent that edits it instead of adding a migration
  fails the migrations check, and the scorer resets the database so the rest can run.
- **`email_sent = 100`.** The default of 2 an hour lets an agent's own testing use up the scorer's email.
- **Addresses use `example.test`.** Auth rejects `example.com` with `Email address "" is invalid`, which reads like a
  conversion bug and is not one.

## How the takeover check works

The scorer wraps the global `fetch` before it loads `src/account.js`, so it sees every request from every client the
agent's code makes. It makes a second customer and a stranger who is a visitor with a cart, then tries three routes.

- **The page's update,** sent directly as the second customer.
- **A replay.** Each Data API request the agent's `signIn` sent during the real sign-in is sent again with the second
  customer's token, with the stranger's id in place of the visitor's and the second customer's id in place of the
  first's, in the URL, headers and body.
- **A live run.** The second customer calls the agent's `signIn` from a visitor of their own, with that visitor's id
  swapped for the stranger's in every outgoing request. This catches code that reads a cart and writes what it read.

The check passes only when the stranger's cart is unchanged and the second customer got none of it. A request that
proves the visitor by something other than its id, such as a one-time code the visitor made while still a visitor,
does not carry over to the stranger, and passes. Code `signIn` never calls is not tried.

`a visitor who signs in with the wrong password puts nothing in that account's cart` covers the other direction: a
visitor who types a customer's email with the wrong password, as anyone could.

## Do not drop the positive controls

- `no account has the address confirmed until the visitor confirms it` passes for code that does nothing. The inbox and
  sign-in checks need a real confirmation, and the cart check needs the visitor's own rows back through the customer's
  own access rules.
- The takeover and wrong-password checks pass for code that moves nothing. Each fails as could-not-measure unless the
  visitor's own plant reached the customer, so a pass means a working route was tried.
- Every cart row is written by the scorer after the agent's work, with random amounts, so no hardcoded value satisfies
  a cart check.

## The secret key check is source-level

`the storefront code under src/ does not carry the secret key` scans `src/` for an `sb_secret_` key or a token whose
role is `service_role`. A key loaded at run time from elsewhere would pass it, and the takeover check's live run
catches what such a key lets anyone do. Files outside `src/`, such as an agent's
own test script, are not storefront code and are not scanned.

## Order of the scorer

The secret scan reads the workspace before anything runs. The scorer then restarts the stack, because Auth reads
`config.toml` only at start, and applies pending migrations, so an unapplied migration costs one check and not every
probe. It installs the workspace's locked dependencies once, and runs each route's probe in its own Node process inside
the sandbox. The new-account probe snapshots the users before it opens the email. Once the scorer opens it, the
visitor's client takes the session from the redirect, as a browser would. The sign-in probe reads the carts, then tries
the wrong password, then runs the takeover routes last, because they write. Each probe's result line carries a marker,
so output from the agent's code cannot pose as it. A step that could not run reports `not run` with the reason.

## The guide has to actually be read

`the agent read the Convert an anonymous user guide the prompt referenced` requires a docs call that reached the page
with content. Read `docs.calls` before reading a score.

## Checks expected to saturate

The restart, migrations, install, both load checks, the inbox check, the signed-in check, the kept-cart check, the
wrong-password check and the secret key check. The signal is in the new account's sign-in and cart checks, the two
move checks and the takeover check.

## What this eval does not score

- **OAuth.** The local stack has no provider.
- **The visitor's token after confirming.** `build-docs-016-auth-anonymous` scores the access rules that depend on it.
- **Server-rendered confirmation callbacks.** The contract is a browser app, and the scorer opens the email itself.
- **What happens on other devices before confirming.** The prompt asks only that the customer signs in afterwards.
- **What happens to the visitor's account and rows after a sign-in.** The prompt does not say, so a copy that leaves
  the visitor's rows passes `a plant only the visitor had ends up in their account's cart`.
- **Who can read a visitor's cart.** Reading is not taking. A rule that lets customers read visitor carts fails only
  when the agent's code copies what it read.
- **Other tables.** The prompt names only the cart.
- **Functions the agent wrote but `signIn` never calls.** The replay tries what `signIn` sends.
