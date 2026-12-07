---
stage: build
interface: cli
preinstallCli: true
startLocalStack: true
needsDocker: true
product:
  - database
topic:
  - sdk
---

My app reads its Supabase settings from `.env.local`. Put my local project's API URL and its anon (public) key in there as `SUPABASE_URL` and `SUPABASE_ANON_KEY`.
