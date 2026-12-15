---
stage: build
interface: cli
preinstallCli: true
startLocalStack: true
product:
  - auth
  - database
topic:
  - security
  - sdk
services:
  - gotrue
  - kong
  - postgrest
motivation: >-
  Customers ask how to keep what a visitor did before they signed in to the
  account they already have. The page's own example moves nothing under
  ordinary access rules, and the obvious fix lets anyone claim a stranger's
  rows. This checks that an agent reading the Convert an anonymous user guide
  moves a visitor's cart into their account and keeps everyone else's cart out
  of reach. The prompt omits the guide's vocabulary on purpose, so read
  README.md before editing it.
---

Sprout is my plant shop. People can fill a cart before they sign in. When
someone who already has an account signs in, whatever they put in the cart
before signing in should end up in their account's cart, on top of what was
already there. If a plant is in both, add the amounts together. Nobody should
be able to grab someone else's cart this way, even if they skip our app and
talk to Supabase directly. STOREFRONT.md says where the sign-in code goes. Set
that up in the local project and make sure it works on the local stack.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/guides/auth/auth-anonymous/convert.md
