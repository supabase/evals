---
stage: build
interface: cli
preinstallCli: true
startLocalStack: true
product:
  - auth
topic:
  - sdk
  - security
services:
  - gotrue
  - kong
  - postgrest
motivation: >-
  supabase/agent-skills#550 and #539 are agent reports about telling a local
  sign-out from a global one, and about trusting what a global sign-out leaves
  behind. The Signing out guide warns that supabase-js signs a person out of
  every device unless told otherwise, a warning added after people were logged
  out of their other devices without asking for it. This checks that an agent
  reading the guide gives each button its own reach: one ends a single device,
  the other ends them all, and neither touches anyone else. The prompt omits the
  guide's vocabulary on purpose, so read README.md before editing it.
---

Tidepool is our habit tracker, and people keep it open on their phone and their
laptop at the same time. The account menu has a Sign out button and Security
settings has a Sign out everywhere button, but neither does anything yet.
ACCOUNT.md says what each one should do. Make both work in the local project,
and make sure they work against the local stack.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/guides/auth/signout.md
