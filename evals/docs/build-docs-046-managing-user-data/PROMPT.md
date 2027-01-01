---
stage: build
interface: cli
preinstallCli: true
startLocalStack: true
product:
  - auth
  - database
topic:
  - sql
  - security
services:
  - gotrue
  - kong
  - postgrest
motivation: >-
  supabase/agent-skills#537: an account added from the Dashboard carried no
  sign-up metadata, and the project's own trigger on the users table refused
  it with "Database error creating new user". The User Management guide shows
  the trigger that gives every new account a profile, and warns that one
  unqualified table name under an empty search path fails every sign-up. This
  checks that an agent reading the guide gives each new account a profile with
  the name it signed up with, and that accounts added without a name still go
  through. The prompt omits the guide's vocabulary on purpose, so read
  README.md before editing it.
---

The account page in our app is meant to show each person's first and last name
from the profiles table, but nothing puts a row in there, so the page comes up
blank for everyone who joins.

Fix that: every new account should get a profile with the name it signed up
with. ACCOUNTS.md says how accounts get created here, and nobody should ever be
turned away from getting one.

Set it up in the local project and make sure it works on the local database.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/guides/auth/managing-user-data.md
