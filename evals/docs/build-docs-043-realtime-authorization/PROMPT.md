---
stage: build
interface: cli
preinstallCli: true
startLocalStack: true
product:
  - realtime
  - database
topic:
  - security
  - sdk
services:
  - gotrue
  - kong
  - postgrest
  - realtime
motivation: >-
  Docs pages need evals, and the Realtime Authorization guide was chosen as a
  viable candidate with traffic. This checks that an agent reading it shows who
  has a case open to the case's team and nobody else. The prompt omits the
  guide's vocabulary on purpose, so read README.md before editing it.
---

Casebook is our support team's case tracker. Two people often open the same
case and both reply. I want the top of a case to show who else has it open
right now, and to update as people come and go. CASES.md says where the web
app's part goes.

Cases are team only. Someone outside a case's team should never find out who
has it open, or show up as having it open, even if they skip our app and talk
to Supabase directly. Set that up in the local project and make sure it works
on the local stack.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/guides/realtime/authorization.md
