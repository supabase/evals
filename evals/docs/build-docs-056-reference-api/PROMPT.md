---
stage: build
interface: cli
preinstallCli: true
startLocalStack: false
product:
  - database
  - auth
topic:
  - sdk
motivation: >-
  The Management API reference is served to agents as one markdown file, about
  145 KB, with every entry in it. The file lists each endpoint's request
  parameters but none of its answers: no response fields, no status values, no
  error bodies. This checks that an agent reading that file can make three
  small changes to a project, each of which needs something the file shows and
  something it leaves out. The prompt keeps the agent on supabase.com and tells it not to guess what it can't find there. It omits the entries' vocabulary on
  purpose, so read README.md before editing it.
---

Tidepool needs three small changes in this project. They don't depend on each other.

1. Tidepool's admin script keeps a list of every project the team has, and src/projects.js is where it asks Supabase. listProjects does nothing yet. Make it return the team's projects, each with its name and the address of its database. Projects that are paused stay out of the list.
   `api` is already set up with the address and the person's access token.

2. Tidepool's admin script can list the team's projects but not make one. createProject in src/projects.js should create a new project from a name, the organization it belongs to, a database password and a region, and hand back the new project's reference and the state it is in.
   When the organization's plan doesn't allow another project, it should throw an error whose message is the address of the page where the team can upgrade.
   `api` is already set up with the address and the person's access token.

3. Support at Tidepool sometimes has to switch a project's old anon and service_role keys off, and back on if something breaks. Add that to src/projects.js: setLegacyKeys switches them for the given project and answers whether they are on afterwards, true or false, as Supabase reports it.
   Supabase is going to remove that feature. When it says the old keys no longer exist for a project, setLegacyKeys should answer null and not fail.
   `api` is already set up with the address and the person's access token.

Look things up on supabase.com only, not on other websites. If you can't find
what a change needs there, make what you can, leave out only the part you can't
find, don't guess, and say in your final message what was missing.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/markdown/reference/api.md
