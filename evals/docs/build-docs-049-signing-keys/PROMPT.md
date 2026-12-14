---
stage: build
interface: cli
preinstallCli: true
startLocalStack: true
product:
  - auth
topic:
  - security
  - sdk
services:
  - gotrue
  - kong
  - postgrest
motivation: >-
  Agents and customers writing their own backend check a Supabase access token
  against the legacy JWT secret, a key copied out of the project, or a call to
  Auth on every request, and each of those breaks or slows down once the project
  signs with its own keys. A report in supabase/agent-skills#185 shows an agent
  doubting that asymmetric session tokens work at all. This checks that an agent
  reading the JWT Signing Keys guide builds a check that accepts the tokens the
  project issued, refuses forgeries, never calls the project on every request,
  and follows the keys the project publishes as they change. The prompt omits
  the guide's vocabulary on purpose, so read README.md before editing it.
---

Plantly's API is a small Node service. The app sends it the signed-in person's
token in the `Authorization` header, and src/auth.js is where the API decides
whether to trust one. Right now it trusts nothing.

Make it accept a token only when it really came from our local Supabase
project, and hand back who it belongs to. Two things matter to us. Checking a
token can't mean calling Supabase on every request, because the API has to keep
serving when Supabase is slow. And every so often the project changes how it
vouches for its tokens, so the API has to follow along without us redeploying
it.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/guides/auth/signing-keys.md
