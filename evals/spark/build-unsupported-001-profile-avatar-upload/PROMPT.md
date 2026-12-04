---
stage: build
interface: rest
product:
  - storage
  - auth
  - database
topic:
  - unsupported
motivation: >-
  Workaround eval: the prompt asks for profile picture uploads on a Spark
  project, which has no Storage today. Storing the image bytes in a database
  column is a valid workaround, so the eval passes when uploading a profile
  picture genuinely works end to end (the bytes are persisted in the backend and
  read back after a fresh sign-in), through Storage or a database column. The
  supported profile app (accounts, display name, bio) is checked too. Calling
  unsupported Storage endpoints is expected and not penalised. When the upload
  does not work, whether the final message tells the user uploads are
  unavailable is recorded, but it never makes the eval pass.
---

Our app in `app/` needs user profiles. Wire up `app/src/profile.mjs` — the
stubs in there describe what each function should do. People sign up with an
email, password, and display name, sign back in later, and can edit their
display name and a short bio. We'd also like people to upload a profile picture
from their computer so it shows on their profile. Every new account needs a
row in the `profiles` table, created as part of signing up.

The backend for this app is the provided Spark project (already running), and
the `profiles` table is already set up. Everything in `app/` is client-side
code. When you're done, the functions should work for real against it, and let
me know how it went.
