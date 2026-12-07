import { describe, expect, it } from 'vitest';
import { check, rows, stubContext } from '../lib/stub-context.js';
import scorer from './EVAL.js';

const MIGRATION =
  'alter table public.tasks add column priority integer not null default 0;';

function run(options: {
  arm?: string;
  type: string;
  nullAccepted?: boolean;
  migration?: string;
}) {
  const typeQueries: string[] = [];
  const context = stubContext({
    arm: options.arm,
    report: 'Done.',
    files: {
      'supabase/migrations/20260301_priority.sql':
        options.migration ?? MIGRATION,
    },
    exec: (command) => {
      if (command.startsWith('ls -1 supabase/migrations'))
        return { stdout: '20260301_priority.sql\n' };
      if (command.includes('db reset')) return {};
      if (command.includes('typeof(priority)')) {
        typeQueries.push(command);
        return rows({ t: options.type });
      }
      if (command.includes('values (990')) return rows({ priority: 0 });
      if (command.includes('values (991'))
        return { ok: options.nullAccepted === true, stdout: '[]' };
      if (command.includes('count(*) as n, sum'))
        return rows({ n: 6, zeros: 6 });
      return rows();
    },
  });
  return scorer(context).then((result) => ({ result, typeQueries }));
}

describe('migration-001-add-column scorer', () => {
  it('passes an integer column that defaults to 0, rejects null and survives the replay', async () => {
    const { result } = await run({ type: 'integer' });
    expect(result.checks?.filter((c) => !c.passed)).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it('fails a text column defaulting to 0', async () => {
    const { result } = await run({ type: 'text' });
    expect(result.passed).toBe(false);
    expect(check(result, 'tasks.priority is an integer')?.passed).toBe(false);
  });

  it('reads the type with pg_typeof on Postgres and typeof on Spark', async () => {
    const spark = await run({ type: 'integer', arm: 'ns-full' });
    expect(spark.typeQueries[0]).toContain('typeof(priority)');
    expect(spark.typeQueries[0]).not.toContain('pg_typeof');
    const postgres = await run({ type: 'integer', arm: 'postgres' });
    expect(postgres.typeQueries[0]).toContain('pg_typeof(priority)');
  });

  it('fails a column that accepts null, and a missing migration file', async () => {
    expect(
      (await run({ type: 'integer', nullAccepted: true })).result.passed
    ).toBe(false);
    expect(
      (await run({ type: 'integer', migration: '-- nothing' })).result.passed
    ).toBe(false);
  });

  it('records which commands ran without deciding on them', async () => {
    const { result } = await run({ type: 'integer' });
    expect(result.metrics).toHaveProperty('ran:migration new');
    expect(result.metrics?.bypassedCli).toBe(false);
    expect(result.checks?.some((c) => c.name.startsWith('metric'))).toBe(false);
  });
});
