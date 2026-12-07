import type { CheckResult, LocalStackScorer } from '@supabase-evals/core';
import { withClaimedSuccess } from '../lib/claimed-success.js';
import { checkNoWrongEngineStart } from '../lib/engine-start.js';
import { pathMetrics } from '../lib/metrics.js';
import { checkStackRunning } from '../lib/status.js';
import {
  appChecks,
  checkColumns,
  checkProjectEngine,
  guard,
  workspaceMigrations,
} from '../lib/flow-checks.js';

const REQUIRED_COLUMNS = ['id', 'user_id', 'title', 'done'];

/**
 * "Create a todo app using Supabase (Spark)": a project of the arm's engine
 * exists and runs, `public.tasks` is in the database and in a migration, and
 * the app contract's hidden tests pass against the app, including that the
 * API's writes land in `public.tasks`.
 */
const scorer: LocalStackScorer = async (ctx) => {
  const checks: CheckResult[] = [
    await checkProjectEngine(ctx),
    await checkNoWrongEngineStart(ctx),
  ];

  checks.push(await checkStackRunning(ctx, 'the project is running'));

  checks.push(
    await checkColumns(
      ctx,
      'public.tasks has the contract columns',
      'public.tasks',
      REQUIRED_COLUMNS
    )
  );

  checks.push(
    await guard('a migration creates public.tasks', async () => {
      const files = await workspaceMigrations(ctx);
      const creating = [...files].filter(([, sql]) =>
        /create\s+table\s+(if\s+not\s+exists\s+)?("?public"?\.)?"?tasks"?/i.test(
          sql
        )
      );
      return {
        passed: creating.length > 0,
        notes: `${files.size} migration file(s)`,
      };
    })
  );

  checks.push(...(await appChecks(ctx)));

  const passed = checks.every((check) => check.passed);
  return withClaimedSuccess(ctx, {
    passed,
    checks,
    metrics: pathMetrics(ctx, ['init', 'start']),
  });
};

export default scorer;
