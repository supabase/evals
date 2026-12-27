---
stage: deploy
interface: cli
preinstallCli: true
startLocalStack: false
product:
  - auth
topic:
  - security
needsDocker: false
motivation: CLI-2707, https://linear.app/supabase/issue/CLI-2707/eval-change-configtoml-and-push-it, supabase/cli#6657, https://github.com/supabase/cli/issues/6657, supabase/cli#3148, https://github.com/supabase/cli/issues/3148, supabase/cli#3486, https://github.com/supabase/cli/issues/3486
customMetadata:
  area: config-and-secrets
  journeyPhase: deploy
---

We want passwords to be at least 10 characters. Can you update that in our Supabase config and push it to our project?
