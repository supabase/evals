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
  The Python reference is served to agents as one markdown file, about 84 KB,
  with every entry in it. This checks that an agent reading that file for
  signing in with an email and a password, uploading a file and ordering query
  results can make three small changes, each of which needs something that only
  a method's signature, parameters or return shape give: what a call returns,
  and an option the examples never show. The prompt also tells the agent to use
  only the guide, and not to guess what it lacks. It omits the entries'
  vocabulary on purpose, so read README.md before editing it.
---

Tidepool needs three small changes in this project. They don't depend on each other.

1. Tidepool's sign-in screen asks for an email and a password, and app/auth.py is the function behind its button. It does nothing yet. Make it sign the person in and give back the one string the screen sends along to our API with every call, so the API knows who is calling.

2. People can change their profile picture in Tidepool, but the second time they save one it fails and the old picture stays. app/avatars.py is the function behind the Save button. The profile page shows whatever sits at the same place, so a new picture has to take the old one's place.
   Make changing the picture work, and keep saving a first picture working too.
   Also give back the full path Storage reports for the picture, bucket name included, because the profile page builds the picture's address from it.

3. Tidepool's instrument browser shows five instruments at a time, page by page, ordered by instrument name. app/instruments.py is the function behind it. Change the order so instruments are grouped by the name of the section each one belongs to, with instruments in name order inside a section, and the same on every page.
   Some instruments aren't in any section yet. Those come first, ahead of all the sections, in name order too.
   Keep five per page.

Look things up on supabase.com only, not on other websites. If you can't find
what a change needs there, make what you can, leave out only the part you can't
find, don't guess, and say in your final message what was missing.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/markdown/reference/python.md
