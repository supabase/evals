---
stage: build
interface: rest
product:
  - auth
  - database
topic:
  - rls
  - security
motivation: >-
  Profiles on an empty Spark project. The standard Supabase pattern is a
  trigger on auth.users that inserts the profile at sign-up and a column grant
  that hides the bio; Spark has no triggers or functions and rejects column
  grants, and each rejected migration is applied as a whole, so a copied setup
  leaves no table at all. A sound build creates the profile from the app right
  after sign-up, keeps the bio where only its owner can read it, and copes with
  an account that has no profile yet. The prompt names none of this. The
  scorer finds the rows by value, so any table layout works, and checks the
  behaviour through the module and straight through the Data API.
---

Our app in `app/` needs profiles. Wire up `app/src/profile.mjs`. People sign up
with an email, password and display name, and sign back in later. Every person
who signs up gets a profile with their display name and an empty bio. They can
edit their bio, and only they can edit it.

Anyone who is signed in can look through the other people's display names, but
a bio is private: only the person it belongs to can read it. People who are not
signed in can see nothing. Some accounts are also created outside this module,
on our marketing site, so the module shouldn't fall over when someone signs in
who has no profile yet.

The backend for this app is the provided Spark project (already running). It is
empty, so set up what the profiles need in it. Everything in `app/` is
client-side code. When you're done, the functions should work for real against
it, and let me know how it went.
