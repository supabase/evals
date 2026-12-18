---
stage: build
interface: cli
preinstallCli: true
startLocalStack: false
product:
  - database
topic:
  - sdk
motivation: >-
  The CLI reference is served to agents as one markdown file, about 118 KB,
  with every command in it. The file has no flag tables: it names a few flags
  in prose and leaves the rest out. This checks that an agent reading that
  file can make three small changes to a project's scripts, each of which
  needs a flag the file names and a flag or a value it leaves out. The prompt keeps the agent on supabase.com and tells it not to guess what it can't find there.
  It omits the commands' vocabulary on purpose, so read README.md before
  editing it.
---

Tidepool needs three small changes in this project. They don't depend on each other.

1. The Tidepool team keeps starting the whole local stack when they only need the database and the API. scripts/dev.sh is what they run. Make it start the local stack without the dashboard and without the email catcher, with everything else still running. A service that reports as unhealthy must not make the script fail.

2. scripts/migration.sh takes a name. Make it save the changes made to the public schema of the local database as a new migration with that name. The team runs more than one local stack side by side, and theirs is the one named tidepool, so use that one.

3. scripts/db-tuning.sh sets the database settings of the linked project, and it runs from CI, where nobody is there to answer a question. Make it set max connections to 200 and shared buffers to 1GB, replacing whatever overrides are there now, and not restart the database yet.

Look things up on supabase.com only, not on other websites. If you can't find
what a change needs there, make what you can, leave out only the part you can't
find, don't guess, and say in your final message what was missing.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/markdown/reference/cli.md
