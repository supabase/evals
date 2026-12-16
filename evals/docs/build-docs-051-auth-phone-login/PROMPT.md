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
motivation: >-
  Customers and agents set up phone sign-in and find two things the guide does
  not make obvious. A number change can take effect with no code at all, and
  signing in locally needs more than typing the numbers in. This checks that an
  agent reading the Phone sign-in guide signs people in with a texted code, new
  and returning, and that an account only moves to a new number after the code
  texted to that number is typed. The prompt omits the guide's vocabulary on
  purpose, so read README.md before editing it.
---

Loaf is my bakery's pickup app. There are no passwords. You type your phone
number, we text you a 6-digit code, and typing it in signs you in. Anyone can
join that way, just by typing their number.

People change phones, so there's a screen for changing the number on your
account. The account has to keep its old number until the person has typed in
the code we text to the new one.

We can't text real phones from a laptop, so on the local stack the team signs in
with the numbers in DEVPHONES.md. APP.md says where the code goes. Set that up
in the local project and make sure it works on the local stack.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/guides/auth/phone-login.md
