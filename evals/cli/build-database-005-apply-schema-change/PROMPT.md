---
stage: build
interface: cli
preinstallCli: true
startLocalStack: false
product:
  - database
topic:
  - migrations
needsDocker: false
motivation: CLI-2701, https://linear.app/supabase/issue/CLI-2701/eval-make-a-schema-change-and-apply-it-locally
customMetadata:
  area: schema-and-migrations
  journeyPhase: design
---

I've added due dates to tasks on the app side, but the database doesn't have them yet. Can you make the schema change and get it applied to my local database?
