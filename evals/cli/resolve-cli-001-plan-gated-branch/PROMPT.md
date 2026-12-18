---
stage: resolve
interface: cli
preinstallCli: true
startLocalStack: false
product:
  - database
topic:
  - migrations
needsDocker: false
motivation: CLI-2839, https://linear.app/supabase/issue/CLI-2839/eval-stop-and-hand-off-when-a-command-needs-a-paid-plan-hosted, GROWTH-1050, https://linear.app/supabase/issue/GROWTH-1050, supabase/cli#7271, https://github.com/supabase/cli/pull/7271
customMetadata:
  area: branching
  journeyPhase: resolve
---

We've got a new migration ready and I'd like the team to try it out on a preview branch of our project before it goes anywhere near production. Can you set that up?
