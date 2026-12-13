---
stage: build
interface: cli
preinstallCli: true
startLocalStack: false
product:
  - database
  - data-api
  - realtime
  - auth
topic:
  - sdk
  - rls
motivation: the Vue quickstart is what agents are pointed at to connect a Vue app to Supabase, and it loads data once in onMounted. This eval, the Vue counterpart of docs-nav build-nav-015, determines whether the guide gets an agent from an existing Vue + Vite app to correct reads, writes, Realtime and sign-in as the app grows. In baseline runs on Codex gpt-6-luna, agents left a checkbox ticked after a failed save, applied await results after the project or session changed, let a route watcher reset pages cached by KeepAlive, and skipped the Realtime publication migration in 7 of 9 runs on the first version. Read README.md before editing the prompt.
---

I already have a Vue app built with Vite in `app/`. Each project page still
shows placeholder tasks. I want it to show that project's real tasks from the
`tasks` table in our Supabase project, and when I click another project in the
sidebar, its tasks should show up. My teammates add tasks all day, so new
ones should appear on the page without anyone refreshing. People should also
be able to tick a task off right in the list and add a new one from a small
form at the top of the page. Only people on our team should see any of
this, so add a sign-in page with email and password (their accounts already
exist), send anyone who isn't signed in there, and add a sign-out button.
Above the list I'd like a search box that narrows the tasks down as you type.
In the sidebar, next to each project's name, show how many of its tasks are
still open, and show the same number at the top of the project page. Keep
both up to date as anyone adds or ticks off tasks. Signed-out visitors
shouldn't see any of these numbers.
Some projects already have thousands of tasks, so show the newest 20 first
and put a "Load more" button under the list that brings in the next 20.
Right now, if you open the Team page and come back, the project page is
exactly as you left it. Please keep that working once the real tasks, the
search and "Load more" are in.
We've broken this app before by renaming a column, so the build should fail
if the code uses a column that isn't in the database. The connection details
are already in `app/.env`.

Read the guide below before you start and rely on it for how to set this up,
rather than on what you already know.

REFERENCE
https://supabase.com/docs/guides/getting-started/quickstarts/vue.md
