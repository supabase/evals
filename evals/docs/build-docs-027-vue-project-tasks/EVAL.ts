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
// the user leaves. Channel lifecycle has too many valid shapes for regexes,
// so those two checks use the judge on the agent's source.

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
    const [followsProject, removedOnLeave] = await Promise.all([
      judgeCheck(
        ctx,
        'live updates follow the selected project',
        source,
        stripIndent`
          The app shows a project's tasks on /projects/:id. Vue Router reuses the
          same component instance when only :id changes. Pass only if, in this
          code, the Realtime subscription for new tasks follows the project the
          user is looking at:
          - after navigating from one project to another, events for the new
            project are delivered to the page and the old project's events are
            no longer added to it (a filter such as project_id=eq.<id>, or an
            explicit check of the row's project_id, both count), and
          - switching projects back and forth does not pile up subscriptions:
            the previous channel is removed or unsubscribed before or when a
            new one is created (watcher cleanup, removeChannel before
            re-subscribing, or a keyed <RouterView> that remounts the view
            all count).
          Fail if the channel is only created in onMounted for the first
          project, if switching projects leaves the old channel subscribed, or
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
      {
        name: 'queries the tasks of the current project',
        passed: taskFiles.length > 0 && /\.eq\(\s*['"`]project_id/.test(taskSource),
        notes: `tasks queried in: ${taskFiles.join(', ') || 'none'}`,
      },
      reloadsOnParamChange(files, taskFiles),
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
function reloadsOnParamChange(
  files: Record<string, string>,
  taskFiles: string[]
): CheckResult {
  const watcher = taskFiles.filter((file) =>
    /\b(watch|watchEffect)\s*\(|onBeforeRouteUpdate\s*\(/.test(files[file])
  );
  const keyedView = matching(files, /<(RouterView|router-view)[^>]*:key=/);
  const found = [...watcher, ...keyedView];
  return {
    name: 'reloads tasks when the project id in the URL changes',
    passed: found.length > 0,
    notes: found.length
      ? `handled in: ${found.join(', ')}`
      : 'no watch/watchEffect/onBeforeRouteUpdate next to the tasks query and no keyed <RouterView>',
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
