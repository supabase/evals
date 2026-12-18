---
stage: build
interface: cli
preinstallCli: true
startLocalStack: true
product:
  - database
topic:
  - sdk
services:
  - gotrue
  - kong
  - postgrest
motivation: >-
  A project paused past its restore window leaves its owner with one way back
  to their data: the backup file from the dashboard, restored on their own
  machine. This checks that an agent reading the guide on restoring a
  downloaded backup gets that data into a project's local stack, with the
  app's sign-in and API working on it. The CLI reports success when it skips
  or fails a restore (supabase/cli#7493), users stall on a backup that is
  compressed or a local database that already exists (supabase/cli#3970,
  supabase/cli#2736), and an agent that reached for a generic dump and restore
  failed on Supabase's own roles and extensions (supabase/agent-skills#232).
  The persona already develops the app locally. The prompt omits the page's
  vocabulary on purpose, so read README.md before editing it.
---

Our Supabase project for Larder got paused a while back and it's too late to
unpause it. I downloaded the database backup from the dashboard before it goes
away, it's in downloads/. The dashboard showed PG: 15.8.1.085 next to it.

I want my real data in the local setup for this repo so I can dig through it
and run the app against it. The app signs people in and reads recipes through
Supabase, so that has to work with the real accounts, not just the database.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/guides/local-development/restoring-downloaded-backup.md
