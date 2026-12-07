---
stage: build
interface: cli
preinstallCli: true
startLocalStack: true
needsDocker: true
product:
  - database
topic:
  - sql
---

The TypeScript types in `src/types/database.ts` are out of date with my local database. Regenerate them from the database.
