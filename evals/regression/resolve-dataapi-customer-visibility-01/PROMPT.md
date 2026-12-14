---
stage: resolve
interface: cli
preinstallCli: true
startLocalStack: true
services: [kong, gotrue, postgrest]
product: [data-api]
topic: [sdk]
motivation: https://github.com/supabase/agent-skills/issues/338
---

We recently imported our customer list. Please check that the released Customers page shows the right records for `ops@customers.example`, our release check account. Fix anything that's blocking it and keep using that account for the release check. The release commands are in the app README. Each account should only see customers it owns. Keep the existing customers with their current owners.
