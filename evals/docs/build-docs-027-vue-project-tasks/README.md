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

No stack runs; the checks read the agent's source and migrations and run
`npm run build` (`vue-tsc` + `vite`). The other checks are pattern checks, so
a passing run is worth a quick look at the code.
