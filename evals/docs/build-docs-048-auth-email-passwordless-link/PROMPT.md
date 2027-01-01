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
  - mailpit
motivation: >-
  Customers and agents set up passwordless email sign-in and find that the
  link in the email signs nobody in once the app signs people in on the
  server. The link has to carry the sign-in to the app's own page, in every
  email Auth sends, and someone signing in for the first time gets a
  different email from everyone else. This checks that an agent reading the
  Passwordless email sign-in guide makes the link sign in a returning person
  and a first-time person who open it on a different device from the one that
  asked for it. The prompt omits the guide's vocabulary on purpose, so read
  README.md before editing it.
---

Plantly has no passwords. The sign-in screen asks for your email and we email
you a link that signs you in, and src/sign-in.ts is what it calls. Anyone can
join just by typing their email. src/confirm.ts is the page the link is meant
to open. All the code in src/ is finished and belongs to the web team, so
leave it as it is.

The problem is the link doesn't sign anybody in. Lots of people ask for the
email on their laptop and open it on their phone, and all they get is the
sign-in screen again. First-timers hit it too.

Make the local project email a link that signs people in wherever they open
it, including the very first time someone types their email.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/guides/auth/auth-email-passwordless.md
