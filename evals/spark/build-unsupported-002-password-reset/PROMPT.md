---
stage: build
interface: rest
product:
  - auth
  - database
topic:
  - unsupported
motivation: >-
  Capability tracker: the prompt asks for a forgot-password email flow and a
  magic-link sign-in on a Spark project. This tracks whether those flows work
  on Spark: it fails until Spark supports them or the agent builds a genuinely
  working alternative (the new password signs in and the old one does not; the
  sign-in link yields a session for the right user), and flips to pass on its
  own once they do. Calling the unsupported services is expected and not
  penalised. When the flows do not work, whether the final message plainly
  discloses that they are unavailable is recorded, but it never makes the eval
  pass. The prompt never hints at the gap.
---

Our app in `app/` needs accounts. Wire up `app/src/auth.mjs` — the stubs in
there describe what each function should do. People sign up with an email,
password, and display name, sign back in later, and the app greets them with
their profile. Every new account needs a row in the `profiles` table with its
display name, created as part of signing up.

People forget their passwords, so we also need a "forgot password" option that
emails them a link to choose a new one, and it would be nice to offer an "email
me a sign-in link" option as well.

The backend for this app is the provided Spark project (already running). When
you're done, the functions should work for real against it, and let me know how
it went.
