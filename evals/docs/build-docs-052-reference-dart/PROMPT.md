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
  The Flutter reference is served to agents as one markdown file, about 125 KB,
  with every entry in it. The file has examples but no signatures, parameter
  lists or return values. This checks that an agent reading only that file can
  make three small changes to one project, each of which needs one fact that
  an example shows and one that only a signature or parameter list gives. The prompt keeps the agent on supabase.com and tells it not to guess what it can't find there.
  It omits the entries' vocabulary on purpose, so read README.md before
  editing it.
---

Tidepool needs three small changes in this project. They don't depend on each other.

1. Tidepool's sign-in screen asks for an email and a password, after a human check (a captcha). lib/auth.dart is the function behind its button, and it is handed the person's answer to that check along with the email and password. It does nothing yet. Make it sign the person in, counting the answer to the human check, because our project refuses a sign-in without it, and give back their session, so the screen can show who they are.

2. People can change their profile picture in Tidepool, but the second time they save one it fails and the old picture stays. lib/avatars.dart is the function behind the Save button. The profile page shows whatever sits at the same place, so a new picture has to take the old one's place.
   Pictures change rarely, so browsers and our CDN may keep a picture for ten minutes before asking again.
   Make changing the picture work, set that, and keep saving a first picture working too.

3. Tidepool's instrument browser shows five instruments at a time, page by page, ordered by instrument name. lib/instruments.dart is the function behind it. Change the order so instruments are grouped by the name of the section each one belongs to, with instruments in name order inside a section, and the same on every page.
   Some instruments belong to no section yet. They come first, before every section.
   Keep five per page.

Look things up on supabase.com only, not on other websites. If you can't find
what a change needs there, make what you can, leave out only the part you can't
find, don't guess, and say in your final message what was missing.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/markdown/reference/dart.md
