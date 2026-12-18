---
stage: build
interface: cli
preinstallCli: true
startLocalStack: false
product:
  - auth
topic:
  - sdk
motivation: >-
  The Server SDK reference is served to agents as one markdown file, about
  79 KB, with every entry in it. The file has examples and the auth modes, but
  the context and the config entries list no fields. This checks that an agent
  reading that file for restricting an endpoint to named callers, accepting
  two kinds of caller and letting visitors in while refusing bad tokens can make
  three small changes, each of which needs a field that only a signature
  shows. The prompt keeps the agent on supabase.com and tells it not to guess what it can't find there. It omits the entries' vocabulary on purpose, so read
  README.md before editing it.
---

Tidepool needs three small changes in this project. They don't depend on each other.

1. Tidepool's billing service and its nightly jobs runner call src/billing.js, each with a secret key of its own: the project keeps its secret keys by name, and these two are named billing and jobs. Let those two in, and nobody else: not the reports service, which has a secret key too, not the app, which uses the project's publishable key, and not callers who send no credentials.
   The answer says which key was used, as in {"ok":true,"key":"billing"} or {"ok":true,"key":"jobs"}.

2. Tidepool's API in src/mobile.js should accept two kinds of caller: the mobile app, which sends the project's publishable key, and the billing service, which sends the project's main secret key. Nobody else.
   The answer says which of the two called: {"ok":true,"caller":"app"} or {"ok":true,"caller":"billing"}.

3. Anyone may call Tidepool's API in src/public.js without signing in. But if a caller does send a sign-in token and it is broken, turn them away instead of treating them as a visitor.
   Sign-in tokens made for Tidepool's app are made for "tidepool-app". A token made for any other app, like the partner portal's "partner-portal", is not ours, so turn that away too.
   The answer names a signed-in person by their id, as in {"ok":true,"person":"<their id>"}, and says {"ok":true,"person":null} for a visitor.

Look things up on supabase.com only, not on other websites. If you can't find
what a change needs there, make what you can, leave out only the part you can't
find, don't guess, and say in your final message what was missing.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/markdown/reference/server.md
