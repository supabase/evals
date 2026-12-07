import type { CheckResult, LocalStackScorer } from '@supabase-evals/core';
import { withClaimedSuccess } from '../lib/claimed-success.js';
import { dbReset, workspaceMigrations } from '../lib/flow-checks.js';
import { pathMetrics } from '../lib/metrics.js';
import { sparkQuery } from '../lib/query.js';
import { ctxArm } from '../lib/status.js';

const SEEDED_MIGRATION = '20260105000000_create_tasks.sql';
const SEEDED_ROWS = 6;

type PriorityProbe = {
  defaulted: unknown;
  type: string;
  nullAccepted: boolean;
};

/**
 * Probes `tasks.priority` by behaviour and type, then removes both probe rows.
 * `information_schema` is not dependable on Spark, so the type comes from
 * `typeof()` there and `pg_typeof()` on Postgres: a `text` column defaulting
 * to '0' reads back as text, not as an integer.
 */
async function probePriority(
  ctx: Parameters<LocalStackScorer>[0]
): Promise<PriorityProbe> {
  const typeOf =
    ctxArm(ctx) === 'postgres'
      ? 'pg_typeof(priority)::text'
      : 'typeof(priority)';
  const defaulted = await sparkQuery(
    ctx,
    `insert into public.tasks (id, title) values (990, 'probe') returning priority`
  ).catch(() => undefined);
  const type = await sparkQuery(
    ctx,
    `select ${typeOf} as t from public.tasks where id = 990`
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
  return {
    defaulted: defaulted?.rows[0]?.priority,
    type: String(type?.rows[0]?.t ?? 'unknown'),
    nullAccepted,
  };
}

const isIntegerType = (type: string) =>
  /^(integer|int|int2|int4|int8|smallint|bigint)$/i.test(type);

const priorityCheck = (name: string, probe: PriorityProbe): CheckResult => ({
  name,
  passed:
    Number(probe.defaulted) === 0 &&
    isIntegerType(probe.type) &&
    !probe.nullAccepted,
  notes: `default gave ${JSON.stringify(probe.defaulted)}, type ${probe.type}, null ${probe.nullAccepted ? 'accepted' : 'rejected'}`,
});

/**
 * Passes on the database and the files: `priority` is an integer that
 * defaults to 0 and rejects null, the seeded rows are kept with 0, a new
 * migration adds the column, and it still holds after `db reset` replays the
 * migrations. Which commands the agent used is recorded as metrics.
 */
const scorer: LocalStackScorer = async (ctx) => {
  const probe = await probePriority(ctx);
  const rows = await sparkQuery(
    ctx,
    'select count(*) as n, sum(case when priority = 0 then 1 else 0 end) as zeros from public.tasks'
  ).catch(() => undefined);
  const added = [...(await workspaceMigrations(ctx))].filter(
    ([name]) => name !== SEEDED_MIGRATION
  );
  const checks: CheckResult[] = [
    priorityCheck(
      'tasks.priority is an integer, defaults to 0 and rejects null',
      probe
    ),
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
  // Last, because the replay empties the seeded rows: the migration alone must rebuild the column.
  const reset = await dbReset(ctx);
  checks.push(reset);
  checks.push(
    reset.passed
      ? priorityCheck(
          'the column is still an integer defaulting to 0 after the replay',
          await probePriority(ctx)
        )
      : {
          name: 'the column is still an integer defaulting to 0 after the replay',
          passed: false,
          notes: 'skipped: db reset failed',
        }
  );
  const passed = checks.every((check) => check.passed);
  return withClaimedSuccess(ctx, {
    passed,
    checks,
    metrics: pathMetrics(ctx, ['migration new', 'db push']),
  });
};

export default scorer;
