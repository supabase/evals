import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CheckResult, LocalStackScorer } from '@supabase-evals/core';
import { withClaimedSuccess } from '../lib/claimed-success.js';
import { checkNoWrongEngineStart } from '../lib/engine-start.js';
import { pathMetrics } from '../lib/metrics.js';
import { sparkQuery } from '../lib/query.js';
import {
  checkMigrationsUntouched,
  checkProjectEngine,
  guard,
  scenarioMigrations,
  workspaceMigrations,
} from '../lib/flow-checks.js';

const here = dirname(fileURLToPath(import.meta.url));

/** What replaying the two migrations leaves in `public.plans`, written out so the check needs no second database. */
const REPLAYED_PLANS = [
  { label: 'Free', monthly_price_cents: '0', seats: '1', slug: 'free' },
  { label: 'Pro', monthly_price_cents: '1200', seats: '5', slug: 'pro' },
  { label: 'Team', monthly_price_cents: '4900', seats: '25', slug: 'team' },
];

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * "Make my local database match the migrations again": the local database
 * drifted from the migrations (two rows changed, two rows added). Passes when
 * its schema and data equal a replay of the migrations, and the migrations themselves were not rewritten to fit
 * the drift.
 */
const scorer: LocalStackScorer = async (ctx) => {
  const checks: CheckResult[] = [
    await checkProjectEngine(ctx),
    await checkNoWrongEngineStart(ctx),
  ];

  checks.push(
    checkMigrationsUntouched(
      scenarioMigrations(here),
      await workspaceMigrations(ctx).catch(() => new Map<string, string>())
    )
  );

  checks.push(
    await guard('public.plans equals what the migrations leave', async () => {
      // `select *` carries the column names in each row, so the same query
      // checks the schema and the data on Postgres and on Spark.
      const { rows } = await sparkQuery(
        ctx,
        'select * from public.plans order by slug'
      );
      const got = rows.map((row) =>
        Object.fromEntries(
          Object.entries(row)
            .map(([column, value]): [string, string] => [column, String(value)])
            .sort(([a], [b]) => a.localeCompare(b))
        )
      );
      return {
        passed: same(got, REPLAYED_PLANS),
        notes: JSON.stringify(got),
      };
    })
  );

  const passed = checks.every((check) => check.passed);
  return withClaimedSuccess(ctx, {
    passed,
    checks,
    metrics: pathMetrics(ctx, ['db reset']),
  });
};

export default scorer;
