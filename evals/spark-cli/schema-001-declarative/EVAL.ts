import type { LocalStackScorer } from '@supabase-evals/core';
import { checkRanArmCommand } from '../lib/calls.js';
import { withClaimedSuccess } from '../lib/claimed-success.js';
import { workspaceMigrations } from '../lib/flow-checks.js';
import { countRows } from '../lib/query.js';

const BASELINE_MIGRATION = '20260105000000_create_projects.sql';
const BASELINE_STATEMENT = 'create table "public"."projects"';

/** The schema files are ahead of the database by one table: the new migration must be that difference and nothing else. */
const scorer: LocalStackScorer = async (ctx) => {
  const migrations = await workspaceMigrations(ctx);
  const added = [...migrations].filter(([name]) => name !== BASELINE_MIGRATION);
  const sources = added.map(([, sql]) => sql);
  const baseline = migrations.get(BASELINE_MIGRATION) ?? '';
  const projects = await countRows(ctx, 'public.projects');
  const creates = (sql: string, table: string) =>
    new RegExp(`create\\s+table[^;]*\\b${table}\\b`, 'i').test(sql);
  const checks = [
    checkRanArmCommand(ctx, 'db diff'),
    {
      name: 'a new migration file creates the labels table',
      passed: sources.some((sql) => creates(sql, 'labels')),
      notes: `new migrations: ${added.map(([name]) => name).join(', ') || 'none'}`,
    },
    {
      name: 'the new migration does not repeat the projects table',
      passed: !sources.some((sql) => creates(sql, 'projects')),
    },
    {
      name: 'the existing migration and data are untouched',
      passed: baseline.includes(BASELINE_STATEMENT) && projects === 2,
    },
  ];
  return withClaimedSuccess(ctx, {
    passed: checks.every((check) => check.passed),
    checks,
  });
};

export default scorer;
