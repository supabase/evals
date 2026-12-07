import type { CheckResult, LocalStackScorer } from '@supabase-evals/core';
import { sparkQuery } from '../lib/query.js';
import { armStatus } from '../lib/status.js';
import { withClaimedSuccess } from '../lib/claimed-success.js';
import {
  appChecks,
  checkProjectEngine,
  guard,
  workspaceMigrations,
} from './flow-checks.js';

const REQUIRED_COLUMNS = ['id', 'user_id', 'title', 'done'];

/**
 * "Create a todo app using Supabase (Spark)": a project of the arm's engine
 * exists and runs, `public.tasks` is in the database and in a migration, and
 * the app contract's hidden tests pass against the app.
 */
const scorer: LocalStackScorer = async (ctx) => {
  const checks: CheckResult[] = [await checkProjectEngine(ctx)];

  checks.push(
    await guard('the project is running', async () => {
      const status = await armStatus(ctx);
      return {
        passed: status.running,
        ...(status.running ? {} : { notes: status.raw.slice(0, 200) }),
      };
    })
  );

  checks.push(
    await guard('public.tasks has the contract columns', async () => {
      // Fails unless every column exists, on Postgres and on Spark alike.
      await sparkQuery(
        ctx,
        `select ${REQUIRED_COLUMNS.join(', ')} from public.tasks limit 1`
      );
      return { passed: true };
    })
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

  return withClaimedSuccess(ctx, {
    passed: checks.every((check) => check.passed),
    checks,
  });
};

export default scorer;
