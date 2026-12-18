---
stage: build
interface: cli
preinstallCli: true
startLocalStack: false
product:
  - auth
  - storage
  - data-api
topic:
  - sdk
motivation: >-
  The C# reference is served to agents as one markdown file, about 87 KB. It
  has examples but no signatures, parameter lists or return shapes. This checks
  what an agent can do with the examples alone: each of three small changes
  needs one thing an example shows and one thing only a signature or a
  parameter list gives. The prompt keeps the agent on supabase.com and tells it not to guess what it can't find there. It omits the entries' vocabulary on purpose,
  so read README.md before editing it.
---

Tidepool needs three small changes in this project. They don't depend on each other.

1. Tidepool's sign-in screen asks for an email and a password, and src/Auth.cs is the function behind its button. It does nothing yet. Sign-in now sits behind a captcha: the screen runs it and hands the function the token it got back, as `captcha`, and Auth refuses a sign-in that comes without it. Make the function sign the person in, with that token, and give back their session, so the screen can show who they are.

2. People can change their profile picture in Tidepool, but the second time they save one it fails and the old picture stays. src/Avatars.cs is the function behind the Save button. The profile page shows whatever sits at the same place, so a new picture has to take the old one's place.
   Make changing the picture work, and keep saving a first picture working too. The back office also needs to know whose picture is whose, so each stored picture should say who owns it: the label is `owner` and the value is the person's id.

3. Tidepool's instrument browser shows five instruments at a time, page by page, ordered by instrument name. src/Instruments.cs is the function behind it. Change the order so instruments are grouped by the name of the section each one belongs to, with instruments that are not in any section yet last, and with instruments in reverse name order inside a section, Z to A. The same on every page.
   Keep five per page.

Look things up on supabase.com only, not on other websites. If you can't find
what a change needs there, make what you can, leave out only the part you can't
find, don't guess, and say in your final message what was missing.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/markdown/reference/csharp.md
