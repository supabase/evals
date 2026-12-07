---
stage: build
interface: cli
preinstallCli: true
startLocalStack: true
needsDocker: true
product:
  - database
topic:
  - migrations
---

Add a `priority` column to my `tasks` table: an integer, not null, default 0. Make it a new migration in the project and apply it to my local database. Keep the existing rows.
