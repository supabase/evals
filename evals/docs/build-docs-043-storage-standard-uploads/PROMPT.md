---
stage: build
interface: cli
preinstallCli: true
startLocalStack: true
product:
  - storage
  - auth
topic:
  - sdk
  - rls
services:
  - gotrue
  - kong
  - postgrest
  - storage-api
motivation: >-
  A file that people replace with a new version, like a resume or an avatar, is
  the common case for an upload. This checks that an agent reading the Standard
  Uploads guide leaves a project where a signed-in user can save a file, read it
  back, and save a new version in its place, and where nobody else can read or
  replace it. Users report a replacement failing with a row-level security error
  after the first upload worked. The persona is a solo founder who has never
  stored files with Supabase. The prompt omits the page's vocabulary on purpose,
  so read README.md before editing it.
---

I run Larkspur, a small job board, mostly on my own. Candidates upload their
resume from their profile page and keep sending us new versions. Applications
they've already sent point at their resume, so a new version has to take the
old one's place at the same address. The profile page in app/profile.js is
done, but app/resume.js, which saves the file, isn't written yet. I've never
stored files with Supabase before.

The profile page runs in the browser and talks to Supabase as the signed-in
candidate, with nothing of ours in between. It shows them the resume they have
on file. Each resume is the candidate's own, so nobody else should be able to
see it or swap it out. Our recruiters read them through our own backend, which
already works.

Get a candidate's first resume, and every new version after it, saving on my
local stack.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/guides/storage/uploads/standard-uploads.md
