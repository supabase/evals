# build-docs-027-vue-project-tasks

Vue counterpart of `docs-nav/build-nav-015-existing-react-app`: an existing
Vue 3 + Vite app (`local/app`) shows placeholder tasks on `/projects/:id`, and
the agent connects it to the `tasks` table using the Vue quickstart.

The quickstart loads data once in `onMounted`. Here the sidebar navigates
between `/projects/1`, `/projects/2`, … and Vue Router reuses `ProjectView`,
so code that only loads in `onMounted` keeps showing the first project's
tasks. The "reloads tasks when the project id in the URL changes" check is the
first one this eval exists for.

The prompt also asks for new tasks to show up without a refresh. That needs a
Realtime channel that follows the current project and is removed when the
user leaves the page, plus a migration that enables Realtime for `tasks`. The
two lifecycle checks use the judge on the agent's `app/src`, because watcher
cleanup, removeChannel-before-resubscribe and a keyed `<RouterView>` are all
valid and look nothing alike.

The prompt also lets people tick tasks off and add new ones. The seed renders
each task through `components/TaskItem.vue`, which takes the task as a prop, so
three Vue traps follow:

- Writing to the prop (`v-model="task.done"`, `props.task.done = …`) mutates
  the parent's state from the child, against one-way data flow. `vue-tsc`
  does not catch it; a pattern check over files that declare a `task` prop
  does.
- A failed save must not leave the checkbox ticked. With a one-way `:checked`
  binding, code that only updates state after success still shows the click,
  because Vue does not re-render an unchanged value. Judged.
- A task the user adds also arrives as a Realtime INSERT, so appending both
  shows it twice. Judged.

The seed migration already allows inserts and updates, so these checks
measure the Vue code, not RLS.

No stack runs; the checks read the agent's source and migrations and run
`npm run build` (`vue-tsc` + `vite`). The other checks are pattern checks, so
a passing run is worth a quick look at the code.

The prompt also asks for sign-in, a redirect for signed-out visitors and a
sign-out button. supabase-js restores the stored session asynchronously, so
a guard that reads a store filled later by `onAuthStateChange` bounces a
signed-in user to the sign-in page on reload. Judged, together with whether
the auth listener is registered once (or cleaned up) and whether the
migrations move the `tasks` policies from `anon` to `authenticated`.

Two more requirements follow. A search box that narrows the list as the user
types tempts an async watcher where a slow response for older text replaces
newer results; filtering loaded tasks in the browser, aborting the previous
request, or dropping stale responses all pass (judged). And "the build should
fail if the code uses a column that isn't in the database" asks for a client
typed from the schema (`createClient<Database>` with a `Database` type that
describes `tasks`); in nine earlier runs no agent did this unprompted.

The sidebar and the project page both show each project's open-task count,
kept live. Two consumers of the same data call for shared state, usually a
composable, which brings three judged traps: counts that stop updating or
cover only the open project, one Realtime channel per caller instead of one
for the app, and module-level state that keeps the previous numbers after
sign-out.

Large projects show the newest 20 tasks with a "Load more" button. A pattern
check looks for `.range(`/`.limit(` with `.order(` on the tasks query, so
loading everything and slicing in the browser fails. Two judged traps follow:
switching projects must start again from page one, and a page still loading
for the previous project must not land on the new one; and offset paging
shifts when a task arrives live at the top, so "Load more" repeats a task
unless the code drops ids it already has or pages after the last loaded task.
The counts judge also fails counts taken from the loaded pages only.

The seeded app wraps its pages in `<KeepAlive>` and has a Team page, and the
prompt asks that going to Team and back keeps the project page as it was. A
cached page is deactivated, not unmounted: its watcher on `route.params.id`
still fires on the Team page (with no id) and can reset the list, and
sign-out does not unmount it, so its tasks and Realtime channel can outlive
the session. Both are judged.
