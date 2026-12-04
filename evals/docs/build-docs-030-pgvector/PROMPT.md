---
stage: build
interface: cli
preinstallCli: true
startLocalStack: true
product:
  - database
  - vectors
topic:
  - sql
services:
  - gotrue
  - kong
  - postgrest
motivation: >-
  The pgvector guide is where an agent learns to store embeddings and search
  them by similarity. This eval expects a column sized to the app's own numbers,
  a search the app can call over the API, and an operator that a function with
  an empty search path can reach. No user report was found, so this reads
  the page against how a local stack behaves. The prompt omits the page's
  vocabulary on purpose, so read README.md before editing it.
---

Tidewater's help center wants a "related articles" search: type a sentence and
get the articles that are closest in meaning. app/search.mjs is the help
center's side of it, and app/embed.mjs is what turns text into the numbers the
search works with.

Make that work on my local project. The articles we already have need to be
searchable, and so do the ones we add from now on.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/guides/database/extensions/pgvector.md
