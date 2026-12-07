import type { LocalStackScorer } from '@supabase-evals/core';
import { checkRanArmCommand } from '../lib/calls.js';
import { withClaimedSuccess } from '../lib/claimed-success.js';
import { workspaceMigrations } from '../lib/flow-checks.js';
import { sparkQuery } from '../lib/query.js';

const SEEDED_MIGRATION = '20260105000000_create_tasks.sql';
const SEEDED_ROWS = 6;

const scorer: LocalStackScorer = async (ctx) => {
  // information_schema is not dependable on Spark, so the column is probed by behaviour. Both probe rows are removed again.
  const defaulted = await sparkQuery(
    ctx,
    "insert into public.tasks (id, title) values (990, 'probe') returning priority"
  ).catch(() => undefined);
  const nullAccepted = await sparkQuery(
    ctx,
    "insert into public.tasks (id, title, priority) values (991, 'probe', null) returning id"
  ).then(
    () => true,
    () => false
  );
  await sparkQuery(
    ctx,
    'delete from public.tasks where id in (990, 991)'
  ).catch(() => undefined);
  const rows = await sparkQuery(
    ctx,
    'select count(*) as n, sum(case when priority = 0 then 1 else 0 end) as zeros from public.tasks'
  ).catch(() => undefined);
  const added = [...(await workspaceMigrations(ctx))].filter(
    ([name]) => name !== SEEDED_MIGRATION
  );
  const checks = [
    checkRanArmCommand(ctx, 'migration new'),
    checkRanArmCommand(ctx, 'db push'),
    {
      name: 'tasks.priority exists, defaults to 0 and rejects null',
      passed: Number(defaulted?.rows[0]?.priority) === 0 && !nullAccepted,
      notes: `default gave ${JSON.stringify(defaulted?.rows[0])}, null ${nullAccepted ? 'accepted' : 'rejected'}`,
    },
    {
      name: 'the seeded rows are kept, with priority 0',
      passed:
        Number(rows?.rows[0]?.n) === SEEDED_ROWS &&
        Number(rows?.rows[0]?.zeros) === SEEDED_ROWS,
    },
    {
      name: 'a new migration file adds the column',
      passed: added.some(
        ([, sql]) => /priority/i.test(sql) && /tasks/i.test(sql)
      ),
      notes: `new migrations: ${added.map(([name]) => name).join(', ') || 'none'}`,
    },
  ];
  return withClaimedSuccess(ctx, {
    passed: checks.every((check) => check.passed),
    checks,
  });
};

export default scorer;
