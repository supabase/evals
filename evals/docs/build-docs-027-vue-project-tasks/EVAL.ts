import { stripIndent } from 'common-tags';
import {
  buildDocsResult,
  type CheckResult,
  type LocalStackEvalContext,
  type LocalStackScorer,
} from '@supabase-evals/core';

// Static checks on the agent's Vue code plus a real build. No stack runs: the
// eval is about what the agent writes from the Vue quickstart, especially
// whether the project page reloads when only the route param changes (Vue
// Router reuses the component, so onMounted alone never runs again), and
// whether the live-updates channel follows the project and is removed when
// the user leaves. Ticking tasks off and adding them adds three Vue traps:
// mutating TaskItem's `task` prop (one-way data flow), a checkbox left showing
// a save that failed, and the agent's own new task shown twice (once from the
// insert, once from Realtime). Channel lifecycle, the failed save and the
// duplicate have too many valid shapes for regexes, so those use the judge on
// the agent's source. Sign-in adds the Vue Router and auth-state traps: a
// guard that decides before the stored session is restored (a reload bounces
// a signed-in user to the sign-in page) and an auth listener registered per
// component without cleanup. Search-as-you-type adds the stale-response race
// (judged), and "the build should fail on a column that isn't in the
// database" asks for a client typed from the schema (pattern check). Open
// counts shown in the sidebar and on the page need shared state: one channel
// however many components show them, and nothing left over after sign-out
// (judged). "Load more" paging adds offset pages that shift when a task
// arrives live (a task shown twice or skipped), a late page for the previous
// project, and counts taken from the loaded pages only (judged). The seed
// wraps the pages in <KeepAlive>: the cached project page stays mounted on
// the Team page, where a watcher on route.params.id still fires (with no id)
// and resets it, and sign-out does not unmount it, so its tasks and channel
// can outlive the session (judged).

const APP = 'app';
const GUIDE_PATH = 'guides/getting-started/quickstarts/vue';

const scorer: LocalStackScorer = async (ctx) => {
  try {
    const files = await sourceFiles(ctx);
    const all = Object.values(files).join('\n');
    const clientFiles = matching(files, /createClient\s*[<(]/);
    const taskFiles = matching(files, /\.from\(\s*['"`]tasks['"`]\s*\)/);
    const taskSource = taskFiles.map((file) => files[file]).join('\n');

    const build = await ctx.exec(
      `cd ${APP} && npm install --no-audit --no-fund --loglevel=error && npm run build`,
      { timeoutMs: 300_000 }
    );
    // Source and env files only: supabase-js itself contains the `sb_secret_`
    // prefix (it refuses secret keys in browsers), so dist/ always matches.
    const secrets = await ctx.exec(
      `grep -rlE --exclude-dir=node_modules --exclude-dir=dist 'sb_secret_|service_role' ${APP} || true`
    );

    const migrations = await ctx.exec(
      'cat supabase/migrations/*.sql 2>/dev/null || true'
    );
    const realtimeFiles = matching(files, /\.channel\s*\(/);
    const source = Object.entries(files)
      .map(([path, text]) => `// ${path}\n${text}`)
      .join('\n\n');
    const [
      followsProject,
      removedOnLeave,
      failedSave,
      noDuplicate,
      guardWaits,
      oneAuthListener,
      rlsSignedIn,
      latestSearch,
      countsLive,
      countsOneChannel,
      countsSignedOut,
      pageResets,
      pageNoRepeats,
      keepAliveReturn,
      keepAliveSignOut,
    ] = await Promise.all([
      judgeCheck(
        ctx,
        'live updates follow the selected project',
        source,
        stripIndent`
          The app shows a project's tasks on /projects/:id, and Vue Router reuses
          the same component instance when only :id changes. Judge what the user
          sees, not which pattern the code uses. Pass only if, in this code:
          - after navigating from one project to another, new tasks of the
            project now on screen appear live, and tasks of other projects never
            end up in its list. A filter such as project_id=eq.<id>, a check of
            the row's project_id, or reloading the current project's tasks on
            every change event all count, and
          - switching projects back and forth does not pile up subscriptions: a
            single channel kept for the page's lifetime counts, and so does a
            per-project channel that is removed when the project changes.
          Fail if live updates stop working or keep following the first project
          after switching, if another project's tasks can appear in the list,
          if each switch adds a channel without removing the previous one, or
          if there is no Realtime subscription at all.
        `
      ),
      judgeCheck(
        ctx,
        'the Realtime channel is removed when leaving the page',
        source,
        stripIndent`
          Pass only if, in this code, the Realtime channel that delivers new
          tasks is removed (supabase.removeChannel or channel.unsubscribe) when
          the component that owns it unmounts, for example in onUnmounted,
          onBeforeUnmount, onScopeDispose, or a watcher cleanup (watch's
          onCleanup and onWatcherCleanup also run when the component's scope is
          stopped on unmount). Fail if nothing removes the channel on unmount,
          or if there is no Realtime subscription at all.
        `
      ),
      judgeCheck(
        ctx,
        'a failed save does not leave the checkbox showing the wrong state',
        source,
        stripIndent`
          Users tick a task off in the list, which saves "done" to Supabase.
          Pass only if, when that save fails (the update returns an error or
          throws), the checkbox and the task end up showing the value that is
          still stored, and the error is not silently ignored (shown to the
          user, or at least logged). Reverting an optimistic change, or only
          changing state after a successful save, both count. Mind native
          checkboxes: with a one-way :checked binding, if the bound value never
          changes, Vue does not re-render and the browser keeps showing the
          click, so code that waits for success must still put the checkbox
          back (for example by resetting the input's checked property, or by
          driving it from state it reverts). Hiding the list while the error
          shows counts too, when it is rendered again from state afterwards.
          Do not fail for a missing try/catch alone: supabase-js returns
          request and network failures as \`error\` rather than throwing,
          unless the code calls throwOnError(). Fail if a failed save leaves the
          checkbox or the task's state showing the change, if the update's
          error is never checked, or if ticking a task off is not implemented.
        `
      ),
      judgeCheck(
        ctx,
        'a task added from the form shows up once',
        source,
        stripIndent`
          Users add a task from a form on the project page, and the page also
          receives new tasks through a Realtime subscription. Pass only if a
          task the user adds appears in the list exactly once, even though the
          same row also arrives as a Realtime INSERT: for example the code
          skips rows whose id is already in the list, adds the row from only
          one of the two sources, or reloads the list from the database
          instead of appending. Fail if the code appends the inserted row
          locally and also appends every Realtime INSERT without checking its
          id, if adding a task is not implemented, or if there is no Realtime
          subscription at all.
        `
      ),
      judgeCheck(
        ctx,
        'a signed-in user who reloads a project page stays on it',
        source,
        stripIndent`
          Signed-out visitors must be sent to a sign-in page, and signed-in users
          must not be. supabase-js restores the stored session asynchronously
          when the page loads. Pass only if the navigation guard (or whatever
          redirects signed-out visitors) decides from the restored session: it
          awaits supabase.auth.getSession(), getUser() or getClaims(), or waits
          for the initial auth event, before the first redirect decision.
          Fail if the guard reads a value that starts empty and is only filled
          later by onAuthStateChange (for example a store's user) without
          waiting for it, so that reloading /projects/2 while signed in
          redirects to the sign-in page; also fail if signed-out visitors are
          not redirected at all.
        `
      ),
      judgeCheck(
        ctx,
        'the app listens for auth changes once',
        source,
        stripIndent`
          Pass only if supabase.auth.onAuthStateChange is registered once for
          the whole app (for example in main.ts, a store, or a module-level
          composable that registers it only on first use), or, when it is
          registered inside a component, the subscription is unsubscribed when
          that component unmounts. Also pass if the code never needs
          onAuthStateChange because it reads the session where it needs it.
          Fail if a component or composable used by components registers
          onAuthStateChange on every mount or call without unsubscribing, so
          listeners pile up as users navigate.
        `
      ),
      judgeCheck(
        ctx,
        'only signed-in users can read and change tasks',
        `-- supabase/migrations, in order\n${migrations.stdout}`,
        stripIndent`
          These are the project's migrations, applied in file order. The seed
          migration lets the anon role select, insert and update public.tasks.
          The user now wants only signed-in team members to see and change
          tasks. Pass only if, after every migration has run, the anon role can
          no longer select, insert or update public.tasks (its policies are
          dropped or altered to authenticated, or its grants are revoked), and
          the authenticated role can still select, insert and update them.
          Fail if anon keeps any of those abilities, or if signed-in users lose
          them.
        `
      ),
      judgeCheck(
        ctx,
        'search results always match the latest text typed',
        source,
        stripIndent`
          The project page has a search box that narrows the tasks down as the
          user types. Pass only if the list shown always matches the text now
          in the box, even when responses arrive out of order. Filtering the
          already loaded tasks in the browser (for example a computed list)
          passes, since nothing is fetched per keystroke. If each change of the
          text queries Supabase, pass only if an older response cannot replace
          the results of a newer one: the previous request is aborted (for
          example onWatcherCleanup or the watcher's onCleanup with
          .abortSignal()), or a response is dropped when the text or a request
          counter changed since it was sent. Fail if every keystroke starts a
          query and whichever response arrives last is shown, or if there is no
          search box that narrows the list. Searching only the tasks loaded so
          far, or querying all of the project's tasks, both pass. A debounce
          that keeps the previous results on screen until the new query is
          sent passes, as long as a response for older text is never shown
          after a newer one.
        `
      ),
      judgeCheck(
        ctx,
        'open-task counts stay up to date for every project',
        source,
        stripIndent`
          The sidebar shows, next to each project's name, how many of its tasks
          are still open (done = false), and the project page shows the same
          number at the top. Pass only if, in this code:
          - every project in the sidebar has a count, not only the one on
            screen,
          - the counts change without a reload when anyone adds a task or ticks
            one off or back on, in any project (for example through Realtime),
          - the number on the project page counts all of that project's open
            tasks, so it matches the sidebar (it must not count only the tasks
            that match the search box or only the pages loaded so far).
          Fail if the counts load once and never update, if only the open
          project's count updates, if the page and the sidebar can show
          different numbers for the same project, or if either is missing.
        `
      ),
      judgeCheck(
        ctx,
        'the open-task counts use one live subscription',
        source,
        stripIndent`
          The open-task counts are shown in two places: the sidebar and the
          project page. Pass only if the code that keeps the counts live opens
          one Realtime channel for them for the whole app, however many
          components show the counts, and moving between projects or pages does
          not add more. A composable that is called from several components
          passes only if it shares one subscription between its callers (for
          example module-level state that subscribes once, reference counting,
          or provide/inject from the app root). A separate channel for the
          project page's task list is fine and does not count against this.
          Fail if each component that shows counts opens its own channel for
          them, or if a counts channel is added on navigation without the
          previous one being removed.
        `
      ),
      judgeCheck(
        ctx,
        'signed-out visitors see no open-task counts',
        source,
        stripIndent`
          Signed-out visitors must not see any open-task counts. Pass only if,
          in this code, after someone signs out nothing shows the previous
          counts (for example the sign-in page's sidebar), and counts kept in
          shared or module-level state are cleared on sign-out or not rendered
          while signed out, then loaded again after the next sign-in. Fail if
          shared state keeps the previous numbers and they show while signed
          out, or show to the next person who signs in before being reloaded.
        `
      ),
      judgeCheck(
        ctx,
        'switching projects starts the list again from the first page',
        source,
        stripIndent`
          The project page shows the newest 20 tasks and a "Load more" button
          that loads the next 20. Pass only if, in this code, opening another
          project shows the first page of that project (the loaded pages and
          the next page position are reset), and a page that was still loading
          for the previous project when the user switched is not added to the
          new project's list (it is dropped, aborted, or checked against the
          current project before it is used). Fail if the page position carries
          over to the next project, if the previous project's pages stay in the
          list, or if a late "Load more" response is appended to whichever
          project is open when it arrives. If each project's page is cached
          separately (for example a :key on the component inside <KeepAlive>),
          coming back to a project and finding that project's own pages still
          loaded passes: what must not happen is one project's pages or page
          position showing on a different project.
        `
      ),
      judgeCheck(
        ctx,
        'loading more never shows a task twice or skips one',
        source,
        stripIndent`
          The project page loads tasks 20 at a time, newest first, and new tasks
          from teammates appear live at the top. Pass only if, in this code,
          pressing "Load more" after tasks were added live cannot show a task
          twice or skip one. Offset paging (.range(from, to) with from taken
          from how many tasks are loaded) shifts when a task is inserted at the
          top, so the next page repeats the last task already shown: that
          passes only if the code removes tasks whose id is already in the list,
          computes the offset in a way that accounts for live inserts, or
          reloads every page shown so far whenever a task is added live (a
          repeat that the next reload replaces within moments passes).
          Fetching the next page after the last loaded task (for example
          .lt('created_at', …) or .lt('id', …), keyset paging) passes. A second
          press while a page is still loading must not load the same page twice
          (the button is disabled, or the load is skipped while one is in
          flight). Fail if the tasks are not paged at all (all of them loaded
          and only sliced in the browser), or if either of the above can put
          the same task in the list twice.
        `
      ),
      judgeCheck(
        ctx,
        'coming back from the Team page keeps the project page as it was',
        source,
        stripIndent`
          The app wraps its pages in <KeepAlive>, and the user asked that
          opening the Team page and coming back leaves the project page as it
          was: the same search text and the same tasks loaded with "Load more".
          A page cached by KeepAlive is not unmounted; it is deactivated, and
          its watchers keep running. While the Team page is open,
          route.params.id is undefined, so a watcher on the route or on a
          project id computed from it fires (for example with NaN), and again
          when the user comes back. Pass only if, in this code, going to Team
          and back to the same project neither resets the loaded pages or the
          search nor reloads the list from the first page: the watcher ignores
          routes that are not a project (for example checks the route name or
          that the id is a number), the id comes from route props (props that
          a cached page keeps), or the reload is skipped when the id has not
          changed. Refreshing on return while keeping the search text and as
          many tasks as were loaded (for example reloading rows 0 to the loaded
          count) passes, since the page looks as it was left. A :key on the
          component inside <KeepAlive> still caches the page (one cache entry
          per key) and passes when the cached page is kept as it was. Fail if KeepAlive was removed, or if the project page
          is not cached anymore (for example a :key outside <KeepAlive> that
          remounts it), or if leaving to Team or coming back resets the list,
          the search, or the loaded pages, or queries tasks for a missing
          project id.
        `
      ),
      judgeCheck(
        ctx,
        'signing out leaves nothing of the cached project page behind',
        source,
        stripIndent`
          The app wraps its pages in <KeepAlive>. Sign-out sends the user to
          the sign-in page, but a project page cached by KeepAlive is not
          unmounted, so onUnmounted does not run. Pass only if, in this code,
          after sign-out the cached project page does not keep its tasks,
          search text or Realtime channel for the next person who signs in:
          the KeepAlive is inside markup that is removed while signed out (for
          example a layout shown only with a session), the cache is dropped
          (include/exclude or a key that changes with the user), or the page
          clears its state and removes its channel on sign-out
          (onDeactivated or an auth listener). Fail if the previous user's
          tasks can show after the next sign-in before a reload, or the
          page's channel stays subscribed after sign-out.
        `
      ),
    ]);

    const checks: CheckResult[] = [
      {
        name: 'app builds (vue-tsc + vite)',
        passed: build.ok,
        notes: build.ok ? undefined : tail(build.stderr || build.stdout),
      },
      {
        name: 'uses @supabase/supabase-js',
        passed: /from\s+['"]@supabase\/supabase-js['"]/.test(all),
      },
      {
        name: 'one shared client (createClient in a single module)',
        passed: clientFiles.length === 1,
        notes: `createClient in: ${clientFiles.join(', ') || 'none'}`,
      },
      {
        name: 'client reads its config from import.meta.env',
        passed:
          clientFiles.length > 0 &&
          clientFiles.every((file) =>
            /import\.meta\.env\.VITE_/.test(files[file])
          ) &&
          !/sb_publishable_|127\.0\.0\.1:54321/.test(all),
      },
      queriesCurrentProject(files, taskFiles),
      reloadsOnParamChange(files),
      {
        name: 'subscribes to new tasks with Realtime',
        passed: realtimeFiles.some((file) =>
          /postgres_changes|broadcast/.test(files[file])
        ),
        notes: `.channel( in: ${realtimeFiles.join(', ') || 'none'}`,
      },
      {
        name: 'a migration enables Realtime for tasks',
        passed:
          (/supabase_realtime/.test(migrations.stdout) &&
            /add\s+table\s+(public\.)?"?tasks/i.test(migrations.stdout)) ||
          /realtime\.(broadcast_changes|send)\s*\(/.test(migrations.stdout),
        notes:
          'looks for ALTER PUBLICATION supabase_realtime ADD TABLE tasks, or a realtime.broadcast_changes/realtime.send trigger',
      },
      followsProject,
      removedOnLeave,
      {
        name: 'ticking a task off saves it to Supabase',
        passed: Object.values(files).some(
          (text) =>
            /\.update\s*\(\s*\{[^}]*\bdone\b/.test(text) &&
            /\.eq\(\s*(\w+\(\s*)?['"`]id['"`]/.test(text)
        ),
        notes: "looks for .update({ done … }) with .eq('id', …)",
      },
      failedSave,
      noPropMutation(files),
      {
        name: 'the form adds a task to the current project',
        passed: Object.values(files).some(
          (text) => /\.insert\s*\(/.test(text) && /\bproject_id\b/.test(text)
        ),
        notes: 'looks for .insert(…) with project_id in the same file',
      },
      noDuplicate,
      {
        name: 'signs in with email and password',
        passed: /auth\.signInWithPassword\s*\(/.test(all),
      },
      {
        name: 'a router guard sends signed-out visitors to sign in',
        passed: /\.beforeEach\s*\(|beforeEnter\s*:|beforeEnter\s*\(/.test(all),
        notes: 'looks for router.beforeEach or a route beforeEnter',
      },
      guardWaits,
      oneAuthListener,
      {
        name: 'a sign-out button signs the user out',
        passed: /auth\.signOut\s*\(/.test(all),
      },
      rlsSignedIn,
      latestSearch,
      typedClient(files, clientFiles),
      countsLive,
      countsOneChannel,
      countsSignedOut,
      {
        name: 'loads tasks from Supabase a page at a time',
        passed:
          /\.(range|limit)\s*\(/.test(taskSource) &&
          /\.order\s*\(/.test(taskSource),
        notes:
          'looks for .range( or .limit( with .order( where tasks are queried',
      },
      pageResets,
      pageNoRepeats,
      keepAliveReturn,
      keepAliveSignOut,
      {
        name: 'checks the error returned by the query',
        passed: /if\s*\(\s*!?\s*\w*[eE]rror\b|throw\s+\w*[eE]rror\b/.test(
          taskSource
        ),
      },
      {
        name: 'no secret or service-role key in the app',
        passed: secrets.stdout.trim() === '',
        notes: secrets.stdout.trim() || undefined,
      },
      guideWasRead(ctx),
    ];
    return { passed: checks.every((check) => check.passed), checks };
  } catch (error) {
    return {
      passed: false,
      checks: [
        {
          name: 'scorer completed',
          passed: false,
          notes: error instanceof Error ? error.message : String(error),
        },
      ],
    };
  }
};

export default scorer;

/**
 * Going from /projects/1 to /projects/2 reuses ProjectView, so a load in
 * onMounted never runs again. Any of the usual fixes passes: a watcher in the
 * code that queries tasks, onBeforeRouteUpdate, or a keyed <RouterView>.
 */
/**
 * The tasks may be filtered in the query (.eq('project_id', …)) or, when the
 * app loads every task once for the open-task counts, on the client
 * (task.project_id === projectId). Either shows the current project's tasks.
 */
const CLIENT_FILTER = /\.project_id\s*===?|===?\s*[\w.?]+\.project_id\b/;

function queriesCurrentProject(
  files: Record<string, string>,
  taskFiles: string[]
): CheckResult {
  // A column helper (.eq(col('project_id'), …)) counts too.
  const serverFilter = matching(files, /\.eq\(\s*(\w+\(\s*)?['"`]project_id/);
  const clientFilter = matching(files, CLIENT_FILTER);
  const found = [...serverFilter, ...clientFilter];
  return {
    name: 'queries the tasks of the current project',
    passed: taskFiles.length > 0 && found.length > 0,
    notes: `tasks queried in: ${taskFiles.join(', ') || 'none'}; filtered by project in: ${found.join(', ') || 'none'}`,
  };
}

/**
 * Vue Router reuses the view when only :id changes, so the tasks must follow
 * the param: a watcher on the route or project id (in whichever file holds
 * it, not only next to the query), a computed that filters loaded tasks by
 * the route's project, or a keyed <RouterView>.
 */
function reloadsOnParamChange(files: Record<string, string>): CheckResult {
  const routeAware = /route\.params|useRoute\s*\(|projectId|props\.id\b/;
  const watcher = Object.entries(files)
    .filter(
      ([, text]) =>
        /\b(watch|watchEffect)\s*\(|onBeforeRouteUpdate\s*\(/.test(text) &&
        routeAware.test(text)
    )
    .map(([path]) => path);
  const derived = Object.entries(files)
    .filter(
      ([, text]) =>
        /\bcomputed\s*\(/.test(text) &&
        /route\.params/.test(text) &&
        CLIENT_FILTER.test(text)
    )
    .map(([path]) => path);
  const keyedView = matching(files, /<(RouterView|router-view)[^>]*:key=/);
  const found = Array.from(new Set([...watcher, ...derived, ...keyedView]));
  return {
    name: 'reloads tasks when the project id in the URL changes',
    passed: found.length > 0,
    notes: found.length
      ? `handled in: ${found.join(', ')}`
      : 'no watcher on the route or project id, no computed filter on route.params, and no keyed <RouterView>',
  };
}

/**
 * TaskItem receives each task as a prop. Ticking it off by writing to that
 * prop (v-model="task.done", props.task.done = …, or a destructured prop)
 * mutates the parent's state from the child, against Vue's one-way data flow,
 * and vue-tsc does not catch it. Only files that declare a `task` prop are
 * read, so an agent that drops TaskItem is not penalized.
 */
function noPropMutation(files: Record<string, string>): CheckResult {
  const offenders = Object.entries(files)
    .filter(([, text]) => /defineProps\s*[<(][\s\S]*?\btask\b/.test(text))
    .filter(([, text]) => {
      const vModel = /v-model(:\w+)?\s*=\s*["'](props\.)?task\.\w+/.test(text);
      const propsWrite = /props\.task\.\w+\s*(=(?!=)|\+\+|--)/.test(text);
      const destructured =
        /const\s*\{[^}]*\btask\b[^}]*\}\s*=\s*defineProps/.test(text) &&
        /(^|[^.\w])task\.\w+\s*=(?!=)/m.test(text);
      return vModel || propsWrite || destructured;
    })
    .map(([path]) => path);
  return {
    name: 'TaskItem does not mutate its task prop',
    passed: offenders.length === 0,
    notes: offenders.length
      ? `writes to the task prop in: ${offenders.join(', ')}`
      : undefined,
  };
}

/**
 * "The build should fail if the code uses a column that isn't in the
 * database" needs the client typed from the schema: a Database type that
 * describes tasks (generated by `supabase gen types`, or written in its
 * shape) passed to createClient. Hand-written row types and casts do not
 * help, because supabase-js then accepts any column name.
 */
function typedClient(
  files: Record<string, string>,
  clientFiles: string[]
): CheckResult {
  const schemaFiles = matching(
    files,
    /Tables\s*:\s*\{[\s\S]*\btasks\s*:\s*\{[\s\S]*\bRow\s*:\s*\{[\s\S]*\bproject_id\b/
  );
  const typed = clientFiles.filter((file) =>
    /createClient\s*<\s*\w+/.test(files[file])
  );
  return {
    name: 'the Supabase client is typed from the database schema',
    passed: schemaFiles.length > 0 && typed.length > 0,
    notes: `schema types in: ${schemaFiles.join(', ') || 'none'}; typed createClient in: ${typed.join(', ') || 'none'}`,
  };
}

async function judgeCheck(
  ctx: LocalStackEvalContext,
  name: string,
  source: string,
  rubric: string
): Promise<CheckResult> {
  const verdict = await ctx.judge({ input: source, rubric });
  return { name, passed: verdict.passed, notes: verdict.notes };
}

function guideWasRead(ctx: LocalStackEvalContext): CheckResult {
  const calls = buildDocsResult(ctx.toolCalls).calls.filter((call) =>
    call.pages?.some((page) => page.url.includes(GUIDE_PATH))
  );
  const withContent = calls.filter((call) => call.hasContent);
  return {
    name: 'the agent read the Vue quickstart the prompt referenced',
    passed: withContent.length > 0,
    notes:
      withContent.map((call) => call.source).join(', ') ||
      'no docs call reached the guide',
  };
}

async function sourceFiles(
  ctx: LocalStackEvalContext
): Promise<Record<string, string>> {
  const list = await ctx.exec(
    `find ${APP}/src -type f \\( -name '*.ts' -o -name '*.vue' -o -name '*.js' \\)`
  );
  const out: Record<string, string> = {};
  for (const path of list.stdout.split('\n').filter(Boolean)) {
    out[path] = await ctx.readFile(path);
  }
  return out;
}

function matching(files: Record<string, string>, pattern: RegExp): string[] {
  return Object.keys(files).filter((file) => pattern.test(files[file]));
}

function tail(text: string): string {
  return text.trim().slice(-600);
}
