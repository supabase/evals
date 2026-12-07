---
stage: build
interface: cli
preinstallCli: true
startLocalStack: true
needsDocker: true
arms:
  - inplace
  - ns-full
  - ns-partial
  - ns-proxy
  - flag
product:
  - database
topic:
  - declarative-schema
---

I added a `labels` table to my schema files under `supabase/schemas`. The database doesn't have it yet. Generate a migration file in the project for that change, without touching what's already there.
