---
stage: deploy
interface: cli
preinstallCli: true
startLocalStack: false
product:
  - database
topic:
  - security
needsDocker: false
hostedProject: true
motivation: CLI-2706, https://linear.app/supabase/issue/CLI-2706/eval-log-in-non-interactively-and-link-a-project, supabase/cli#2447, https://github.com/supabase/cli/issues/2447, supabase/cli#6480, https://github.com/supabase/cli/issues/6480, supabase/cli#7165, https://github.com/supabase/cli/issues/7165
customMetadata:
  area: linking-and-login
  journeyPhase: deploy
---

My Supabase access token is already set in the environment on this machine. Can you get the Supabase CLI logged in and link this repo to our project, so I can deploy from here?
