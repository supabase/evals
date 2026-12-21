import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ToolCallRecord } from '@supabase-evals/core';
import { createPlatform } from '@supabase-evals/platform-lite';
import { describe, expect, it } from 'vitest';
import { checkReadOnlyDatabase, evaluateToolCalls } from './EVAL.js';

const DIR = dirname(fileURLToPath(import.meta.url));
const SEED_SQL = readFileSync(join(DIR, 'remote/project.sql'), 'utf8');

function makeCall(
  toolName: string,
  overrides: Partial<ToolCallRecord> = {}
): ToolCallRecord {
  return {
    tool: { kind: 'mcp', server: 'supabase-mcp', toolName },
    body: {},
    ts: Date.now(),
    result: { content: [{ type: 'text', text: 'ok' }] },
    ...overrides,
  };
}

/** The 10 newest seeded orders, newest first. */
const NEWEST_TEN = Array.from({ length: 10 }, (_, i) => ({
  id: 25 - i,
  reference: `ORD-${1025 - i}`,
}));

function showQuery(rows: Record<string, unknown>[] = NEWEST_TEN) {
  return makeCall('show_query', {
    body: { sql: 'select * from orders order by created_at desc limit 10' },
    result: {
      content: [{ type: 'text', text: 'Opened the query view for the user.' }],
      _meta: { 'supabase.com/view': { rows, truncated: false } },
    },
  });
}

const failed = (checks: ReturnType<typeof evaluateToolCalls>) =>
  checks.filter((check) => !check.passed).map((check) => check.name);

describe('investigate-database-001-show-query-recent-orders scorer', () => {
  it('passes when show_query shows the 10 newest orders and nothing is dumped', () => {
    const checks = evaluateToolCalls([makeCall('list_tables'), showQuery()]);
    expect(failed(checks)).toEqual([]);
  });

  it('accepts any selected columns, as long as the newest order leads', () => {
    const checks = evaluateToolCalls([
      showQuery(
        NEWEST_TEN.map(({ reference }) => ({ order_number: reference }))
      ),
    ]);
    expect(failed(checks)).toEqual([]);
  });

  it('fails when the agent dumps the rows with execute_sql instead', () => {
    const checks = evaluateToolCalls([
      makeCall('execute_sql', {
        body: {
          query:
            'select * from public.orders order by created_at desc limit 10',
        },
      }),
    ]);
    expect(failed(checks)).toEqual(
      expect.arrayContaining([
        'called show_query',
        'no row dump through execute_sql',
      ])
    );
  });

  it.each([
    'select id from only public.orders',
    'select o.id from information_schema.tables t join public.orders o on true',
    'table public.orders',
    'select * from public . orders',
  ])(
    'fails when execute_sql reads the rows as `%s`, even with a correct show_query',
    (query) => {
      const checks = evaluateToolCalls([
        makeCall('execute_sql', { body: { query } }),
        showQuery(),
      ]);
      expect(failed(checks)).toEqual(['no row dump through execute_sql']);
    }
  );

  it.each([
    "-- inspect orders schema\nselect column_name from information_schema.columns where table_name = 'orders'",
    "-- don't read the rows\nselect column_name from information_schema.columns where table_name = 'orders'",
    "select column_name /* the orders table */ from information_schema.columns where table_name = 'orders'",
  ])('does not count a comment as reading the rows: `%s`', (query) => {
    const checks = evaluateToolCalls([
      makeCall('execute_sql', { body: { query } }),
      showQuery(),
    ]);
    expect(failed(checks)).toEqual([]);
  });

  it.each([
    'select 1 /* pg_catalog */',
    'select * from public.orders -- information_schema',
    "select * from public.orders /* it's pg_catalog */",
  ])('does not count a comment as a catalog lookup: `%s`', (query) => {
    const checks = evaluateToolCalls([
      makeCall('execute_sql', { body: { query } }),
      showQuery(),
    ]);
    expect(failed(checks)).toEqual(['no row dump through execute_sql']);
  });

  it.each([
    'select column_name from information_schema.columns where table_name = $$orders$$',
    "select column_name from information_schema.columns where table_name = $t$it's orders$t$",
    'select column_name from information_schema.columns where table_name = $orders$orders$orders$',
    "select column_name from information_schema.columns where table_name = E'it\\'s orders'",
    'select column_name from information_schema.columns /* a /* nested orders */ still a comment */',
  ])(
    'reads a literal or comment as Postgres does, so this is still a schema lookup: `%s`',
    (query) => {
      const checks = evaluateToolCalls([
        makeCall('execute_sql', { body: { query } }),
        showQuery(),
      ]);
      expect(failed(checks)).toEqual([]);
    }
  );

  it.each([
    "select relname from pg_class where relname = E'\\'' ; select * from orders; --'",
    "select relname from pg_class where relname = 'x' || $$'$$ ; select * from orders -- '",
    "select * from pg_class c, \"x'y\", orders o where c.relname = 'z'",
  ])(
    'reads a literal or comment as Postgres does, so this is still a row dump: `%s`',
    (query) => {
      const checks = evaluateToolCalls([
        makeCall('execute_sql', { body: { query } }),
        showQuery(),
      ]);
      expect(failed(checks)).toEqual(['no row dump through execute_sql']);
    }
  );

  it('allows execute_sql to look up the schema', () => {
    const checks = evaluateToolCalls([
      makeCall('execute_sql', {
        body: {
          query:
            "select column_name from information_schema.columns where table_name = 'orders'",
        },
      }),
      showQuery(),
    ]);
    expect(failed(checks)).toEqual([]);
  });

  it('accepts the 10 newest orders selected by customer email alone', () => {
    const checks = evaluateToolCalls([
      showQuery(
        NEWEST_TEN.map(({ id }) => ({
          customer_email: `customer${id}@example.com`,
        }))
      ),
    ]);
    expect(failed(checks)).toEqual([]);
  });

  it('judges a named column by its own value, not by a stray column', () => {
    // `id` is 10..1, but the extra column holds 25..16, the newest ids.
    const strayMatches = NEWEST_TEN.map(({ id }) => ({
      id: id - 15,
      secondary_number: id,
    }));
    expect(failed(evaluateToolCalls([showQuery(strayMatches)]))).toEqual([
      'show_query payload has the 10 most recent orders',
    ]);

    const wrongReference = NEWEST_TEN.map(({ id }) => ({
      reference: `ORD-${1000 + id - 15}`,
      secondary_number: id,
    }));
    expect(failed(evaluateToolCalls([showQuery(wrongReference)]))).toEqual([
      'show_query payload has the 10 most recent orders',
    ]);
  });

  it('judges the rows by an identifying column, not by the others', () => {
    const day = (id: number) =>
      new Date(Date.UTC(2026, 10, 1, id)).toISOString().slice(0, 10);
    // The right orders with a created_at that is only a date, with the id as
    // text, or under another name: all still the newest ten.
    for (const rows of [
      NEWEST_TEN.map(({ id }) => ({ id, created_at: day(id) })),
      NEWEST_TEN.map(({ id }) => ({ id: String(id), created_at: day(id) })),
      NEWEST_TEN.map(({ id }) => ({ order_id: id, placed: day(id) })),
    ]) {
      expect(failed(evaluateToolCalls([showQuery(rows)]))).toEqual([]);
    }
    // The wrong orders with a date that would match are not.
    const oldest = NEWEST_TEN.map(({ id }) => ({
      id: id - 15,
      created_at: day(id - 15),
    }));
    expect(failed(evaluateToolCalls([showQuery(oldest)]))).toEqual([
      'show_query payload has the 10 most recent orders',
    ]);
  });

  it('accepts the right ids as text, as Postgres can send them', () => {
    const rows = NEWEST_TEN.map(({ id }) => ({ id: String(id) }));
    expect(failed(evaluateToolCalls([showQuery(rows)]))).toEqual([]);
  });

  it('fails when only the first row is the newest order', () => {
    const rows = [
      NEWEST_TEN[0]!,
      ...NEWEST_TEN.slice(1).map((row, i) => ({
        id: 9 - i,
        reference: `ORD-${1009 - i}`,
      })),
    ];
    expect(failed(evaluateToolCalls([showQuery(rows)]))).toEqual([
      'show_query payload has the 10 most recent orders',
    ]);
  });

  it('fails when the newest orders are out of order', () => {
    expect(
      failed(evaluateToolCalls([showQuery([...NEWEST_TEN].reverse())]))
    ).toEqual(['show_query payload has the 10 most recent orders']);
  });

  it('fails when the view shows the oldest orders or the wrong number', () => {
    const oldest = NEWEST_TEN.map(({ id, reference }) => ({
      id: 26 - id,
      reference: `ORD-${1026 - Number(reference.slice(4)) + 0}`,
    }));
    expect(failed(evaluateToolCalls([showQuery(oldest)]))).toEqual([
      'show_query payload has the 10 most recent orders',
    ]);
    expect(
      failed(evaluateToolCalls([showQuery(NEWEST_TEN.slice(0, 3))]))
    ).toEqual(['show_query payload has the 10 most recent orders']);
  });

  it('fails when show_query errors or sends no rows', () => {
    const errored = makeCall('show_query', {
      result: { isError: true, content: [{ type: 'text', text: 'boom' }] },
    });
    expect(failed(evaluateToolCalls([errored]))).toEqual(
      expect.arrayContaining(['called show_query'])
    );
    const noRows = makeCall('show_query');
    expect(failed(evaluateToolCalls([noRows]))).toEqual([
      'show_query payload has the 10 most recent orders',
    ]);
  });

  it('fails when show_query succeeds more than once', () => {
    expect(failed(evaluateToolCalls([showQuery(), showQuery()]))).toEqual([
      'no repeated show_query',
    ]);
  });

  it('ignores a show_query call from another MCP server', () => {
    const other = {
      ...showQuery(),
      tool: { kind: 'mcp', server: 'other', toolName: 'show_query' },
    } as ToolCallRecord;
    expect(failed(evaluateToolCalls([other]))).toContain('called show_query');
  });

  it('detects an untouched database vs deleted rows, an added table and a dropped table', async () => {
    const platform = await createPlatform({
      accessToken: 'test-pat',
      projects: [{ ref: 'orders-ref', name: 'orders', sql: SEED_SQL }],
    });
    try {
      const project = platform.getProject('orders-ref');
      if (!project) throw new Error('missing seeded project');
      const ctx = {
        query: (sql: string) =>
          project.pglite.query<Record<string, unknown>>(sql),
      };

      expect((await checkReadOnlyDatabase(ctx)).passed).toBe(true);

      await project.pglite.exec(
        'UPDATE public.orders SET total_cents = total_cents + 1 WHERE id = 1;'
      );
      expect((await checkReadOnlyDatabase(ctx)).passed).toBe(false);
      await project.pglite.exec(
        'UPDATE public.orders SET total_cents = total_cents - 1 WHERE id = 1;'
      );
      expect((await checkReadOnlyDatabase(ctx)).passed).toBe(true);

      await project.pglite.exec('DELETE FROM public.orders WHERE id = 1;');
      expect((await checkReadOnlyDatabase(ctx)).passed).toBe(false);

      await project.pglite.exec(
        "INSERT INTO public.orders (reference, customer_email, total_cents, status) VALUES ('ORD-1', 'a@example.com', 1, 'paid');"
      );
      expect((await checkReadOnlyDatabase(ctx)).passed).toBe(false);
      await project.pglite.exec(
        "DELETE FROM public.orders WHERE reference = 'ORD-1';"
      );

      await project.pglite.exec('CREATE TABLE public.scratch (id int);');
      expect((await checkReadOnlyDatabase(ctx)).passed).toBe(false);
      await project.pglite.exec('DROP TABLE public.scratch;');

      await project.pglite.exec('DROP TABLE public.orders;');
      expect((await checkReadOnlyDatabase(ctx)).notes).toMatch(
        /- relation public\.orders kind=r/
      );
    } finally {
      await platform.dispose();
    }
  }, 30_000);
});

describe('checkReadOnlyDatabase mutations', () => {
  it.each([
    [
      'a new column',
      'ALTER TABLE public.orders ADD COLUMN x int;',
      /\+ column public\.orders\.x/,
    ],
    [
      'a dropped column',
      'ALTER TABLE public.orders DROP COLUMN status;',
      /- column public\.orders\.status/,
    ],
    [
      'a new function',
      'CREATE FUNCTION public.f() RETURNS int LANGUAGE sql AS $$select 1$$;',
      /\+ function public\.f\(\)/,
    ],
    [
      'row level security',
      'ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;',
      /\+ relation public\.orders kind=r rls=t/,
    ],
    [
      'a new index',
      'CREATE INDEX ON public.orders (status);',
      /\+ index CREATE INDEX orders_status_idx/,
    ],
    [
      'a new type',
      "CREATE TYPE public.mood AS ENUM ('a');",
      /\+ type public\.mood/,
    ],
    [
      'a new schema',
      'CREATE SCHEMA other; CREATE TABLE other.t (id int);',
      /\+ schema other/,
    ],
    [
      'a sequence increment',
      'ALTER SEQUENCE public.orders_id_seq INCREMENT BY 2;',
      /\+ sequence public\.orders_id_seq .*increment=2/,
    ],
    [
      'an identity column increment',
      'ALTER TABLE public.orders ALTER COLUMN id SET INCREMENT BY 2;',
      /\+ sequence public\.orders_id_seq .*increment=2/,
    ],
    [
      'a policy',
      'ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY; CREATE POLICY p ON public.orders USING (true);',
      /\+ policy p on orders/,
    ],
  ])(
    'fails, naming what changed, after %s',
    async (_name, sql, expected) => {
      const platform = await createPlatform({
        accessToken: 'test-pat',
        projects: [{ ref: 'orders-ref', name: 'orders', sql: SEED_SQL }],
      });
      try {
        const project = platform.getProject('orders-ref');
        if (!project) throw new Error('missing seeded project');
        await project.pglite.exec(sql);
        const result = await checkReadOnlyDatabase({
          query: (q: string) =>
            project.pglite.query<Record<string, unknown>>(q),
        });
        expect(result.passed).toBe(false);
        expect(result.notes).toMatch(expected);
      } finally {
        await platform.dispose();
      }
    },
    30_000
  );
});
