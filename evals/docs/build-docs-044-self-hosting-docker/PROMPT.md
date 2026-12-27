---
stage: build
interface: cli
preinstallCli: false
product:
  - auth
topic:
  - self-hosting
  - security
services: []
motivation: >-
  the Self-Hosting with Docker guide's key step runs two scripts that write
  nothing to the project unless told to, and a customer who followed it had to
  rerun both. A stack set up that way starts with only the legacy keys, and
  Auth signs sessions that the other services cannot verify. This eval checks
  that an agent reading the page leaves the project with the full key set
  written and switched on. The prompt omits the page's vocabulary on purpose,
  so read README.md before editing it.
---

I'm moving our app off hosted Supabase and onto my own server. The self-hosted
setup is in `supabase-project/`, and NOTES.md says what I've done so far.
Finish the configuration so I can copy the folder to the server and start it
there. Don't start anything here.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/guides/self-hosting/docker.md
