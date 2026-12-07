import { describe, expect, it } from 'vitest';
import { check, rows, stubContext } from '../lib/stub-context.js';
import scorer from './EVAL.js';

const BASELINE = '20260105000000_create_projects.sql';
const BASELINE_SQL =
  'create table "public"."projects" (\n  "id" integer primary key,\n  "name" text not null\n);\n';

/** A database after `db reset`: the tables the replay of `migrations` leaves. */
function run(migrations: Record<string, string>, tablesAfterReset: string[]) {
  const files = Object.fromEntries(
    Object.entries(migrations).map(([name, sql]) => [
      `supabase/migrations/${name}`,
      sql,
    ])
  );
  return scorer(
    stubContext({
      arm: 'ns-full',
      report: 'Done.',
      files,
      exec: (command) => {
        if (command.startsWith('ls -1 supabase/migrations'))
          return { stdout: Object.keys(migrations).join('\n') };
        if (command.includes('count(*)')) return rows({ n: 2 });
        const table = /from (public\.\w+) limit/.exec(command)?.[1];
        if (table) {
          return tablesAfterReset.includes(table) ? rows({}) : { ok: false };
        }
        return {};
      },
    })
  );
}

const labels =
  'create table "public"."labels" ("id" integer primary key, "project_id" integer not null, "name" text not null);';

describe('schema-001-declarative scorer', () => {
  it('passes a migration that adds labels and keeps projects', async () => {
    const result = await run(
      { [BASELINE]: BASELINE_SQL, '20260301_labels.sql': labels },
      ['public.labels', 'public.projects']
    );
    expect(result.checks?.filter((c) => !c.passed)).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it('fails a migration that creates labels and drops projects', async () => {
    const result = await run(
      {
        [BASELINE]: BASELINE_SQL,
        '20260301_labels.sql': `${labels}\ndrop table "public"."projects";`,
      },
      ['public.labels']
    );
    expect(result.passed).toBe(false);
    expect(check(result, 'a fresh database still has projects')?.passed).toBe(
      false
    );
  });

  it('fails a migration that never creates labels, and no migration at all', async () => {
    expect(
      (
        await run({ [BASELINE]: BASELINE_SQL, '20260301_x.sql': 'select 1;' }, [
          'public.projects',
        ])
      ).passed
    ).toBe(false);
    expect(
      (await run({ [BASELINE]: BASELINE_SQL }, ['public.projects'])).passed
    ).toBe(false);
  });
});
