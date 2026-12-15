# build-docs-050-auth-anonymous-conversion

## What this eval measures

The subject is [Convert an anonymous user](https://supabase.com/docs/guides/auth/auth-anonymous/convert), not the agent.
The prompt is a product request plus the page's url, and the checks say whether an agent that read the page produced
working code. A gap in the page counts as a failure here.

One claim: a visitor who adds and confirms an email becomes a customer who can sign back in with that email and a
password, and still has the cart they filled as a visitor.

The usual wrong turn is to create a new account for the email. The new account signs in, but the cart stays with the
visitor's account. `the customer still has the cart they filled as a visitor` is where that shows.

The neighbouring evals do not cover this. `build-docs-016-auth-anonymous` scores the access rules and converts the
guest itself. No eval scores the Identity Linking guide.

## Do not reintroduce the vocabulary

The prompt says "fill a cart without making an account", "save their cart", "confirm it from their inbox" and "pick a
password". Keep all of these out of `PROMPT.md`:

anonymous, guest, is_anonymous, convert, permanent, link, identity, updateUser, signUp, email change, verifyOtp, OTP,
manual linking, session, refresh, JWT, upgrade, user id.

The seed is the world the user already has, so `src/visitor.js` calls `signInAnonymously()` by name.

## The seed carries the contract

- **`STOREFRONT.md` fixes the two calls.** `createAccount(supabase, email)` runs when the visitor submits an email.
  `choosePassword(supabase, password)` runs after they click the link in the email. Both get the client the visitor
  shopped with. The contract lives in the seed, so loading `src/account.js` is a positive control and not a discovery
  question.
- **`src/visitor.js` starts the visitor's session.** That is another scenario's subject, so it is pre-solved and says so.
  The scorer starts its own visitor session rather than calling it.
- **`enable_confirmations = true`.** The prompt asks for a confirmed email, so the seed turns it on. An agent that turns
  it off fails `the address stays off every account until the visitor confirms it` and the inbox check.
- **`enable_manual_linking = false`.** The page lists manual linking as a prerequisite. Adding an email works with it off
  on CLI 2.117.0 and 2.122.0, so the seed leaves it off and the eval does not reward the switch.
- **`email_sent = 100`.** The default of 2 an hour lets an agent's own testing use up the scorer's email.
- **Addresses use `example.test`.** Auth rejects `example.com` with `Email address "" is invalid`, which reads like a
  conversion bug and is not one.

## Do not drop the positive controls

`the address stays off every account until the visitor confirms it` passes for code that does nothing. The inbox check
and the sign-in check need the code to send a real confirmation, and the cart check needs the visitor's own rows back
through the customer's own access rules.

The cart rows are written by the scorer after the agent's work, so no hardcoded value satisfies the cart check.

## Order of the scorer

The scorer restarts the stack first, because Auth reads `config.toml` only at start. It applies pending migrations next,
so an unapplied migration costs one check and not every probe. The probe then runs the agent's `src/account.js` in Node
inside the sandbox, with the workspace's locked dependencies. It snapshots the users before it opens the email. Each
later step reports `not run` with the reason when an earlier one stopped it. The probe's result line carries a marker,
so output from the agent's code cannot pose as it.

## The guide has to actually be read

`the agent read the Convert an anonymous user guide the prompt referenced` requires a docs call that reached the page
with content. Read `docs.calls` before reading a score.

## Checks expected to saturate

The restart, migrations, install, load and inbox checks. The signal is in the sign-in check and the cart check.

## What this eval does not score

- **OAuth.** The local stack has no provider to link.
- **The visitor's token after confirming.** `build-docs-016-auth-anonymous` scores the access rules that depend on it.
- **Server-rendered confirmation callbacks.** The contract is a browser app, and the scorer clicks the link itself.
- **What happens on other devices before confirming.** The prompt asks only that the customer signs in afterwards.
