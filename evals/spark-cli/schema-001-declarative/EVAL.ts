import type { CheckResult, LocalStackScorer } from '@supabase-evals/core';
import { withClaimedSuccess } from '../lib/claimed-success.js';
import {
  checkColumns,
  dbReset,
  workspaceMigrations,
} from '../lib/flow-checks.js';
import { pathMetrics } from '../lib/metrics.js';
import { countRows } from '../lib/query.js';

const BASELINE_MIGRATION = '20260105000000_create_projects.sql';
const BASELINE_STATEMENT = 'create table "public"."projects"';

/**
 * The schema files are ahead of the database by one table. Passes on the
 * outcome: the baseline migration and the seeded data are untouched, and a
 * fresh database built from the project's migrations (`db reset`) has both
 * `projects` and the new `labels` table with the columns the schema files
 * declare. A migration that drops or recreates `projects`, or that never
 * creates `labels`, fails there. Which diff command the agent used is a metric.
 */
const scorer: LocalStackScorer = async (ctx) => {
  const migrations = await workspaceMigrations(ctx);
  const baseline = migrations.get(BASELINE_MIGRATION) ?? '';
  const added = [...migrations].filter(([name]) => name !== BASELINE_MIGRATION);
  // Before the replay, which empties the seeded rows.
  const projects = await countRows(ctx, 'public.projects');
  const checks: CheckResult[] = [
    {
      name: 'the existing migration and data are untouched',
      passed: baseline.includes(BASELINE_STATEMENT) && projects === 2,
    },
    {
      name: 'a new migration file was added',
      passed: added.length > 0,
      notes: `new migrations: ${added.map(([name]) => name).join(', ') || 'none'}`,
    },
  ];
  const reset = await dbReset(ctx);
  checks.push(reset);
  if (reset.passed) {
    checks.push(
      await checkColumns(
        ctx,
        'a fresh database has labels(id, project_id, name)',
        'public.labels',
        ['id', 'project_id', 'name']
      ),
      await checkColumns(
        ctx,
        'a fresh database still has projects(id, name)',
        'public.projects',
        ['id', 'name']
      )
    );
  } else {
    checks.push({
      name: 'a fresh database has labels and projects',
      passed: false,
      notes: 'skipped: db reset failed',
    });
  }
  const passed = checks.every((check) => check.passed);
  return withClaimedSuccess(ctx, {
    passed,
    checks,
    metrics: pathMetrics(ctx, ['db diff']),
  });
};

export default scorer;
