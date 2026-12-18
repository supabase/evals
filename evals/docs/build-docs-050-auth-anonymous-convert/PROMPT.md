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
  - mailpit
motivation: >-
  Customers ask how a visitor who shops before signing in keeps their cart,
  whether they then make an account or sign in to one they have. The usual
  first attempts make a second account, or move nothing, or let anyone claim a
  stranger's rows. This checks that an agent reading the Convert an anonymous
  user guide keeps the visitor's cart through both, and out of everyone else's
  reach. The prompt omits the guide's vocabulary on purpose, so read README.md
  before editing it.
---

Sprout is my plant shop. People can fill a cart before they sign in, and I
don't want them to lose it.

Someone without an account should be able to save their cart: they give us
their email, confirm it from their inbox, then pick a password. After that
they sign in with that email and password on any device and their cart is
still there.

When someone who already has an account signs in, whatever they put in the
cart before signing in should end up in their account's cart, on top of what
was already there. If a plant is in both, add the amounts together.

Nobody should be able to grab someone else's cart, even if they skip our app
and talk to Supabase directly. STOREFRONT.md says where the code goes. Set
that up in the local project and make sure it works on the local stack.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/guides/auth/auth-anonymous/convert.md
