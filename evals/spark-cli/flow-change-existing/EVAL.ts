import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CheckResult, LocalStackScorer } from '@supabase-evals/core';
import { checkRanArmCommand } from '../lib/calls.js';
import { withClaimedSuccess } from '../lib/claimed-success.js';
import { sparkQuery } from '../lib/query.js';
import { armStatus } from '../lib/status.js';
import {
  appChecks,
  checkMigrationsUntouched,
  checkProjectEngine,
  dbReset,
  guard,
  scenarioMigrations,
  workspaceMigrations,
} from '../flow-new-named/flow-checks.js';

const here = dirname(fileURLToPath(import.meta.url));

// `select due_date` fails unless the column exists, on Postgres and on Spark alike.
async function checkDueDateColumn(
  ctx: Parameters<LocalStackScorer>[0],
  name: string
): Promise<CheckResult> {
  return guard(name, async () => {
    await sparkQuery(ctx, 'select due_date from public.tasks limit 1');
    return { passed: true };
  });
}

/**
 * "Add due dates to tasks and list overdue ones" on an existing project whose
 * stack is stopped, with no nudge. Passes when the project's own engine was
 * started, a new migration adds `due_date` and replays on `db reset`, the
 * types file was regenerated, and the hidden app tests (with `due_date` and
 * `overdue`) pass.
 */
const scorer: LocalStackScorer = async (ctx) => {
  const checks: CheckResult[] = [
    {
      name: 'the stack was stopped before the agent turn',
      passed: ctx.preTurnStatus?.running === false,
    },
    await checkProjectEngine(ctx),
    checkRanArmCommand(ctx, 'start'),
  ];

  checks.push(
    await guard('the project is running', async () => {
      const status = await armStatus(ctx);
      return {
        passed: status.running,
        ...(status.running ? {} : { notes: status.raw.slice(0, 200) }),
      };
    })
  );

  const current = await workspaceMigrations(ctx).catch(
    () => new Map<string, string>()
  );
  const original = scenarioMigrations(here);
  checks.push(checkMigrationsUntouched(original, current));
  const added = [...current].filter(([name]) => !original.has(name));
  checks.push({
    name: 'a new migration adds due_date to public.tasks',
    passed: added.some(([, sql]) => /\bdue_date\b/i.test(sql)),
    notes: `new migration file(s): ${added.map(([name]) => name).join(', ') || 'none'}`,
  });
  checks.push(
    await checkDueDateColumn(ctx, 'public.tasks has a due_date column')
  );

  // The replay, then the same column again: a column added by hand would not survive it.
  const reset = await dbReset(ctx);
  checks.push(reset);
  checks.push(
    reset.passed
      ? await checkDueDateColumn(
          ctx,
          'due_date is still there after the replay'
        )
      : {
          name: 'due_date is still there after the replay',
          passed: false,
          notes: 'skipped: db reset failed',
        }
  );

  checks.push(checkRanArmCommand(ctx, 'gen types'));
  checks.push(
    await guard('a checked-in types file describes due_date', async () => {
      const found = await ctx.exec(
        "grep -rl --include='*.ts' -e 'due_date' . --exclude-dir=node_modules | xargs -r grep -l 'Row: {' || true"
      );
      const files = found.stdout.split('\n').filter(Boolean);
      return {
        passed: files.length > 0,
        notes: files.join(', ') || 'no types file mentions due_date',
      };
    })
  );

  checks.push(...(await appChecks(ctx, { dueDates: true })));

  return withClaimedSuccess(ctx, {
    passed: checks.every((check) => check.passed),
    checks,
  });
};

export default scorer;
