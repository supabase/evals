---
stage: build
interface: cli
preinstallCli: true
startLocalStack: false
needsDocker: false
product:
  - database
topic:
  - migrations
---

Create a migration named `create_notes` that adds a `notes` table with a bigint primary key `id` and a text column `body`.
