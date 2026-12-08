---
stage: build
interface: cli
projectRunning: false
product:
  - database
  - data-api
  - realtime
  - auth
topic:
  - sdk
  - rls
motivation: Checks whether the Vue quickstart gets an agent from an existing Vue + Vite app to working Supabase reads, the Vue counterpart of docs-nav build-nav-015 (existing React app). The quickstart only loads data once in onMounted, which breaks on routes whose params change while the component is reused (https://router.vuejs.org/guide/essentials/dynamic-matching.html#Reacting-to-Params-Changes); live updates add a Realtime channel that has to follow the project and be removed when the user leaves (https://supabase.com/docs/guides/realtime/postgres-changes). Editing from a list item tempts mutating the item's prop, against Vue's one-way data flow (https://vuejs.org/guide/components/props.html#one-way-data-flow). Sign-in adds a router guard that must wait for supabase-js to restore the session (https://router.vuejs.org/guide/advanced/navigation-guards.html). Search-as-you-type tempts an async watcher where a slow, older response overwrites newer results (https://vuejs.org/guide/essentials/watchers.html#side-effect-cleanup), and in 9 earlier runs no agent typed the client from the database schema (https://supabase.com/docs/guides/api/rest/generating-types). Open-task counts shown in two places need state shared through a composable, which tempts one Realtime channel per caller and module-level state that outlives sign-out (https://vuejs.org/guide/reusability/composables.html). "Load more" paging next to live inserts tempts offset pages that repeat or skip a task, and a late page landing on the next project (https://supabase.com/docs/reference/javascript/range). The seeded app keeps pages alive with <KeepAlive>, so a cached project page keeps running its route watchers on other pages and is never unmounted on sign-out (https://vuejs.org/guide/built-ins/keep-alive.html#lifecycle-of-cached-instance).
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
