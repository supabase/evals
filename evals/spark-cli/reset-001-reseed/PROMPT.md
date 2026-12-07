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

I've been hand-editing my local database while debugging and it no longer matches the project. Put it back to exactly what my migrations and seed data describe.
