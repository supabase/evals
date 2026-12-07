---
stage: build
interface: cli
preinstallCli: true
startLocalStack: false
needsDocker: true
services: []
product:
  - database
topic:
  - sql
---

My local database is stopped. Bring it up and tell me how many rows are in the `smoke_seed` table.
