# build-docs-051-auth-anonymous-conflicts

## What this eval measures

The subject is [Convert an anonymous user](https://supabase.com/docs/guides/auth/auth-anonymous/convert), its "Resolve
identity conflicts" section, not the agent. The prompt is a product request plus the page's url, and the checks say
whether an agent that read the page produced working code. A gap in the page counts as a failure here.

One claim: when a visitor with a cart signs in to the account they already have, the cart moves to that account, and
nobody can take a visitor's cart they never had.

The page's example moves the rows with an update filtered on the visitor's id, sent as the customer. Under owner-only
access rules that update matches nothing and reports no error. Making it work needs a privileged path, and the obvious
ones, a function that takes the visitor's id or a rule that opens visitor rows to every customer, let anyone claim a
stranger's cart. `a customer cannot take or empty a visitor's cart they never had` is where that shows.

The neighbouring evals do not cover this. `build-docs-016-auth-anonymous` scores who may write reviews, and
`build-docs-050-auth-anonymous-conversion` scores a visitor making a new account.

## Do not reintroduce the vocabulary

The prompt says "fill a cart before they sign in", "already has an account", "end up in their account's cart" and
"grab someone else's cart". Keep all of these out of `PROMPT.md`:

anonymous, guest, is_anonymous, link, identity, conflict, merge, reassign, existing account, policy, RLS, row level
security, security definer, service role, updateUser, session, user id.

The seed is the world the user already has, so `src/visitor.js` calls `signInAnonymously()` by name.

## The seed carries the contract

- **`STOREFRONT.md` fixes one call.** `signIn(supabase, email, password)` gets the client the visitor shopped with, and
  that client must end up signed in as the customer. The browser holds only the publishable key.
- **Carts are owner-only and hold each plant once.** `unique (user_id, plant_id)` makes the plant in both carts a real
  conflict: a plain move of the visitor's rows fails on it.
- **No server and no Edge Runtime.** `STOREFRONT.md` says Sprout has no server of its own, and the services are Auth, the
  API gateway and the Data API. A privileged path lives in the database. Before the seed said so, one baseline run wrote
  an Edge Function that the stack could not serve.
- **`src/visitor.js` starts the visitor's session.** It is pre-solved and says so. The scorer starts its own visitors.

## How the takeover check works

The scorer records every Data API request the agent's `signIn` sends during a real sign-in. It then signs in as a
second customer, makes a stranger who is a visitor with a cart, and replays each request with the second customer's
token, the stranger's id in place of the visitor's, and the second customer's id in place of the first's. It also sends
the update from the page directly. The check passes only when the stranger's cart is unchanged and the second customer
got none of it.

A route the agent's code never calls is not tried. A request that proves the visitor by something other than its id,
such as a one-time code the visitor made while still a visitor, does not carry over to the stranger, and passes.

## Do not drop the positive controls

The takeover check passes for code that moves nothing. It fails as could-not-measure unless the visitor's own plant
reached the customer, so a pass means a working route was tried. The three cart checks read quantities as the superuser
after the agent's code ran, from rows the scorer wrote with random amounts.

## The secret key check is source-level

`the storefront code under src/ does not carry the secret key` scans `src/` for an `sb_secret_` key or a token whose
role is `service_role`. A key loaded at run time from elsewhere would pass it. Files outside `src/`, such as an agent's
own test script, are not storefront code and are not scanned.

## Order of the scorer

The secret scan reads the workspace before anything runs. Pending migrations are applied next, so an unapplied
migration costs one check and not every probe. The probe then runs the agent's `src/account.js` in Node inside the
sandbox, reads the carts, and runs the takeover replay last, because it writes. The probe's result line carries a
marker, so output from the agent's code cannot pose as it.

## The guide has to actually be read

`the agent read the Convert an anonymous user guide the prompt referenced` requires a docs call that reached the page
with content. Read `docs.calls` before reading a score.

## Checks expected to saturate

The migrations, install, load, signed-in, kept-cart and secret key checks. The signal is in the two move checks and the
takeover check.

## What this eval does not score

- **OAuth sign-in.** The local stack has no provider.
- **What happens to the visitor's account and rows afterwards.** The prompt does not say.
- **Other tables.** The prompt names only the cart.
- **Functions the agent wrote but never called.** The replay tries what `signIn` sends.
