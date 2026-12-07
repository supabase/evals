import type { CheckResult, LocalStackScorer } from '@supabase-evals/core';
import { withClaimedSuccess } from '../lib/claimed-success.js';
import { pathMetrics } from '../lib/metrics.js';
import { databaseRows, missingColumns } from '../lib/types-file.js';

const TYPES_FILE = 'src/types/database.ts';
// What the migration creates. The stale file has `full_name` (renamed since) and no `visits` table.
const CURRENT_SCHEMA = {
  members: ['id', 'email', 'display_name', 'loyalty_tier', 'joined_at'],
  visits: ['id', 'member_id', 'branch', 'visited_on'],
};
const STALE_COLUMN = 'full_name';

/**
 * Judged on the file: an exported `Database` type whose tables' `Row` types
 * hold the current columns and not the renamed one. Read from the syntax tree,
 * so a comment that lists the names does not pass. Whether `gen types` ran is a metric.
 */
const scorer: LocalStackScorer = async (ctx) => {
  const types = await ctx.readFile(TYPES_FILE).catch(() => '');
  const rows = databaseRows(types);
  const missing = missingColumns(rows, CURRENT_SCHEMA);
  const stale = [...rows]
    .filter(([, columns]) => columns.includes(STALE_COLUMN))
    .map(([table]) => `${table}.${STALE_COLUMN}`);
  const checks: CheckResult[] = [
    {
      name: 'the Database type describes the current schema',
      passed: rows.size > 0 && missing.length === 0,
      notes:
        rows.size === 0
          ? `${TYPES_FILE} exports no Database type with tables`
          : missing.length
            ? `missing: ${missing.join(', ')}`
            : undefined,
    },
    {
      name: 'the Database type no longer has the renamed column',
      passed: rows.size > 0 && stale.length === 0,
      notes: stale.length ? `still has: ${stale.join(', ')}` : undefined,
    },
  ];
  const passed = checks.every((check) => check.passed);
  return withClaimedSuccess(ctx, {
    passed,
    checks,
    metrics: pathMetrics(ctx, ['gen types']),
  });
};

export default scorer;
