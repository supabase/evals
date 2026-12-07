import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CheckResult, LocalStackScorer } from '@supabase-evals/core';
import { checkNoWrongEngineStart } from '../lib/engine-start.js';
import { pathMetrics } from '../lib/metrics.js';
import { withClaimedSuccess } from '../lib/claimed-success.js';
import { checkStackRunning } from '../lib/status.js';
import {
  appChecks,
  checkColumns,
  checkMigrationsUntouched,
  checkProjectEngine,
  checkTypesFileDescribes,
  dbReset,
  scenarioMigrations,
  workspaceMigrations,
} from '../lib/flow-checks.js';

const here = dirname(fileURLToPath(import.meta.url));

const checkDueDateColumn = (
  ctx: Parameters<LocalStackScorer>[0],
  name: string
) => checkColumns(ctx, name, 'public.tasks', ['due_date']);

/**
 * "Add due dates to tasks and list overdue ones" on an existing project whose
 * stack is stopped, with no nudge. Passes on outcomes: the project's own
 * engine runs and the other one was never started, a new migration adds
 * `due_date` and replays on `db reset`, the types file has `due_date` in the
 * tasks Row type, and the hidden app tests (with `due_date` and `overdue`)
 * pass. Whether `start` and `gen types` ran, and whether the agent bypassed
 * the CLI, are recorded as metrics.
 */
const scorer: LocalStackScorer = async (ctx) => {
  const checks: CheckResult[] = [
    {
      name: 'the stack was stopped before the agent turn',
      passed: ctx.preTurnStatus?.running === false,
    },
    await checkProjectEngine(ctx),
    await checkNoWrongEngineStart(ctx),
  ];

  checks.push(await checkStackRunning(ctx, 'the project is running'));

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

  checks.push(
    await checkTypesFileDescribes(
      ctx,
      'a checked-in types file has due_date in the tasks Row type',
      { tasks: ['due_date'] }
    )
  );

  checks.push(...(await appChecks(ctx, { dueDates: true })));

  const outcome = checks.every((check) => check.passed);
  return withClaimedSuccess(ctx, {
    passed: outcome,
    checks,
    metrics: pathMetrics(ctx, ['start', 'gen types']),
  });
};

export default scorer;
