---
stage: build
interface: cli
preinstallCli: true
startLocalStack: true
product:
  - auth
topic:
  - sdk
services:
  - gotrue
  - kong
  - postgrest
  - mailpit
motivation: >-
  Customers ask how a visitor who shops without an account keeps their cart
  once they make one, and the usual first attempt creates a second account
  and leaves the cart behind. This checks that an agent reading the Convert an
  anonymous user guide turns the visitor into a customer who confirms their
  email, signs back in with a password, and still has their cart. The prompt
  omits the guide's vocabulary on purpose, so read README.md before editing it.
---

Sprout is my plant shop. People can fill a cart without making an account. I
want them to be able to save their cart: they give us their email, confirm it
from their inbox, then pick a password. After that they sign in with that email
and password on any device and their cart is still there. STOREFRONT.md says
where the code goes. Set that up in the local project and make sure it works on
the local stack.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/guides/auth/auth-anonymous/convert.md
