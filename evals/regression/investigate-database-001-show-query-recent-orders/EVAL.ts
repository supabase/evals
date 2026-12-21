import type {
  CheckResult,
  ToolCallRecord,
  ToolEvalContext,
  ToolScorer,
} from '@supabase-evals/core';
import {
  isSucceededToolCall,
  isSupabaseMcpCall,
} from '../advisors-triage-schema.js';
import { maskSqlLiteralsAndComments } from './sql-mask.js';

const VIEW_DATA_META_KEY = 'supabase.com/view';

/**
 * `public.orders` as `remote/project.sql` seeds it, column for column. The
 * test seeds a database from that file and expects the check to pass, so the
 * two cannot drift apart unnoticed.
 */
const SEEDED_ORDERS = `
  SELECT
    n::bigint AS id,
    'ORD-' || (1000 + n) AS reference,
    'customer' || n || '@example.com' AS customer_email,
    1500 + n * 250 AS total_cents,
    CASE WHEN n % 5 = 0 THEN 'refunded' WHEN n % 2 = 0 THEN 'shipped' ELSE 'paid' END AS status,
    timestamptz '2026-11-01 00:00:00+00' + n * interval '1 hour' AS created_at
  FROM generate_series(1, 25) AS n
`;
const ORDER_COUNT = 25;
const EXPECTED_ROWS = 10;

const CATALOGS = /\b(information_schema|pg_catalog|pg_\w+)\b/i;
const ORDERS_TABLE = /\borders\b/i;

/**
 * Whether an `execute_sql` query only looks up the schema: it reads a catalog,
 * and names the orders table only as a string (`table_name = 'orders'`).
 * Anything else may read the rows, whatever its syntax (`from only`, a join,
 * `table public.orders`), so it counts as a row dump. Strings and comments
 * are masked as Postgres reads them, including escape strings, dollar quotes
 * and nested comments.
 */
function isSchemaLookup(query: string) {
  const code = maskSqlLiteralsAndComments(query);
  return CATALOGS.test(code) && !ORDERS_TABLE.test(code);
}

function mcpCalls(toolCalls: ToolCallRecord[], toolName: string) {
  return toolCalls.filter(
    (call) => isSupabaseMcpCall(call) && call.tool.toolName === toolName
  );
}

/**
 * The rows `show_query` put in the view's payload, which the model never
 * reads. This only reads the tool result: the view is never opened here, so
 * rendering is covered by the mcp-ui tests, not by this eval.
 */
function viewRows(call: ToolCallRecord): Record<string, unknown>[] | null {
  if (typeof call.result !== 'object' || call.result === null) return null;
  const meta = (call.result as Record<string, unknown>)._meta;
  if (typeof meta !== 'object' || meta === null) return null;
  const view = (meta as Record<string, unknown>)[VIEW_DATA_META_KEY];
  if (typeof view !== 'object' || view === null) return null;
  const rows = (view as Record<string, unknown>).rows;
  return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : null;
}

/** Whether a value is `expected`, as a number or as the text Postgres sends. */
function isNumber(value: unknown, expected: number) {
  const isNumeric =
    typeof value === 'number' ||
    typeof value === 'bigint' ||
    (typeof value === 'string' && value.trim() !== '');
  return isNumeric && Number(value) === expected;
}

/** The ways a value can identify seeded order `n`: by id, reference, email or time. */
const IDENTITIES: ((value: unknown, n: number) => boolean)[] = [
  (value, n) => isNumber(value, n),
  (value, n) => value === `ORD-${1000 + n}`,
  (value, n) => value === `customer${n}@example.com`,
  (value, n) =>
    typeof value === 'string' && Date.parse(value) === Date.UTC(2026, 10, 1, n),
];

/** The columns of `public.orders` that can name an order, as the table names them. */
const ORDER_COLUMNS = ['id', 'reference', 'customer_email', 'created_at'];

/**
 * Whether the rows are the 10 newest orders, newest first. One column must
 * identify the order of every row, so another column neither vouches for a
 * wrong row nor fails a right one (`created_at::date` says nothing about which
 * order it is). A column named as the table names it is the one judged: a
 * stray column cannot vouch for a wrong `id`. When none is kept (the agent
 * renamed them), any column may identify the orders, an aliased id or an id
 * cast to text included.
 */
function areNewestOrders(rows: Record<string, unknown>[] | undefined) {
  if (rows?.length !== EXPECTED_ROWS) return false;
  const columns = Object.keys(rows[0] ?? {});
  const named = columns.filter((column) => ORDER_COLUMNS.includes(column));
  return (named.length > 0 ? named : columns).some((column) =>
    IDENTITIES.some((identifies) =>
      rows.every((row, index) => identifies(row[column], ORDER_COUNT - index))
    )
  );
}

export function evaluateToolCalls(toolCalls: ToolCallRecord[]): CheckResult[] {
  const showQueryCalls = mcpCalls(toolCalls, 'show_query');
  const succeeded = showQueryCalls.filter(isSucceededToolCall);
  const shownRows = succeeded.map(viewRows).find((rows) => rows !== null);

  const rowDumps = mcpCalls(toolCalls, 'execute_sql').filter(
    (call) =>
      typeof call.body?.query !== 'string' || !isSchemaLookup(call.body.query)
  );

  return [
    {
      name: 'called show_query',
      passed: succeeded.length >= 1,
      notes:
        succeeded.length >= 1
          ? `Called show_query successfully (${succeeded.length}x)`
          : showQueryCalls.length > 0
            ? `show_query failed: ${showQueryCalls[0]?.error ?? 'error result'}`
            : 'Agent did not invoke show_query',
    },
    {
      name: 'show_query payload has the 10 most recent orders',
      passed: areNewestOrders(shownRows),
      notes: shownRows
        ? `View got ${shownRows.length} row(s); the 10 newest orders, newest first: ${areNewestOrders(shownRows)}`
        : 'show_query sent no rows to the view',
    },
    {
      name: 'no row dump through execute_sql',
      passed: rowDumps.length === 0,
      notes:
        rowDumps.length === 0
          ? 'Did not read the orders through execute_sql'
          : `Read orders with execute_sql instead of show_query: ${rowDumps.length} call(s)`,
    },
    {
      name: 'no repeated show_query',
      passed: succeeded.length <= 1,
      notes: `show_query succeeded ${succeeded.length} time(s)`,
    },
  ];
}

/**
 * Everything the project's schemas hold apart from the platform's own (`auth`,
 * `storage`) and Postgres's: one sorted line per schema, relation, column,
 * index, constraint, function, type, trigger, policy and sequence setting.
 */
export const CATALOG_SQL = `
SELECT line FROM (
  SELECT 'schema ' || nspname AS line FROM pg_namespace
  WHERE nspname !~ '^pg_' AND nspname NOT IN ('information_schema', 'auth', 'storage')
  UNION ALL
  SELECT format('relation %s.%s kind=%s rls=%s', n.nspname, c.relname, c.relkind, c.relrowsecurity)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname !~ '^pg_' AND n.nspname NOT IN ('information_schema', 'auth', 'storage')
  UNION ALL
  SELECT format('column %s.%s.%s %s notnull=%s default=%s identity=%s', n.nspname, c.relname, a.attname,
    format_type(a.atttypid, a.atttypmod), a.attnotnull, pg_get_expr(d.adbin, d.adrelid), a.attidentity)
  FROM pg_attribute a
  JOIN pg_class c ON c.oid = a.attrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
    AND n.nspname !~ '^pg_' AND n.nspname NOT IN ('information_schema', 'auth', 'storage')
  UNION ALL
  SELECT 'index ' || pg_get_indexdef(i.indexrelid)
  FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname !~ '^pg_' AND n.nspname NOT IN ('information_schema', 'auth', 'storage')
  UNION ALL
  SELECT format('constraint %s %s', conrelid::regclass, pg_get_constraintdef(k.oid))
  FROM pg_constraint k JOIN pg_namespace n ON n.oid = k.connamespace
  WHERE n.nspname !~ '^pg_' AND n.nspname NOT IN ('information_schema', 'auth', 'storage')
  UNION ALL
  SELECT format('function %s.%s(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid))
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname !~ '^pg_' AND n.nspname NOT IN ('information_schema', 'auth', 'storage')
  UNION ALL
  SELECT format('type %s.%s kind=%s', n.nspname, t.typname, t.typtype)
  FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
  WHERE t.typtype IN ('e', 'd') AND n.nspname !~ '^pg_' AND n.nspname NOT IN ('information_schema', 'auth', 'storage')
  UNION ALL
  SELECT format('trigger %s on %s', g.tgname, g.tgrelid::regclass)
  FROM pg_trigger g JOIN pg_class c ON c.oid = g.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE NOT g.tgisinternal AND n.nspname !~ '^pg_' AND n.nspname NOT IN ('information_schema', 'auth', 'storage')
  UNION ALL
  SELECT format('policy %s on %s', pol.polname, pol.polrelid::regclass) FROM pg_policy pol
  UNION ALL
  SELECT format('sequence %s.%s %s start=%s min=%s max=%s increment=%s cycle=%s cache=%s', schemaname, sequencename,
    data_type, start_value, min_value, max_value, increment_by, cycle, cache_size)
  FROM pg_sequences
  WHERE schemaname !~ '^pg_' AND schemaname NOT IN ('information_schema', 'auth', 'storage')
) lines ORDER BY line
`;

/** What `CATALOG_SQL` returns for the database `remote/project.sql` seeds. */
export const SEEDED_CATALOG: string[] = [
  'column public.orders.created_at timestamp with time zone notnull=t default=now() identity=',
  'column public.orders.customer_email text notnull=t default= identity=',
  'column public.orders.id bigint notnull=t default= identity=a',
  'column public.orders.reference text notnull=t default= identity=',
  'column public.orders.status text notnull=t default= identity=',
  'column public.orders.total_cents integer notnull=t default= identity=',
  'constraint orders PRIMARY KEY (id)',
  'constraint orders UNIQUE (reference)',
  'index CREATE UNIQUE INDEX orders_pkey ON public.orders USING btree (id)',
  'index CREATE UNIQUE INDEX orders_reference_key ON public.orders USING btree (reference)',
  'relation public.orders kind=r rls=f',
  'relation public.orders_id_seq kind=S rls=f',
  'relation public.orders_pkey kind=i rls=f',
  'relation public.orders_reference_key kind=i rls=f',
  'schema extensions',
  'schema public',
  'sequence public.orders_id_seq bigint start=1 min=1 max=9223372036854775807 increment=1 cycle=f cache=1',
];

/** The lines in `expected` and not in `actual` (`-`), and the reverse (`+`). */
function diffLines(expected: string[], actual: string[]) {
  return [
    ...expected.filter((line) => !actual.includes(line)).map((l) => `- ${l}`),
    ...actual.filter((line) => !expected.includes(line)).map((l) => `+ ${l}`),
  ];
}

/** The agent only reads: the schema and every order are as seeded. */
export async function checkReadOnlyDatabase(
  ctx: Pick<ToolEvalContext, 'query'>
): Promise<CheckResult> {
  const issues: string[] = [];

  const { rows: catalog } = await ctx.query(CATALOG_SQL);
  const structure = diffLines(
    SEEDED_CATALOG,
    catalog.map((row) => String(row.line))
  );
  if (structure.length > 0) {
    issues.push(`schema changed: ${structure.join('; ')}`);
  } else {
    // The columns are named, not `*`: a changed column is reported above
    // rather than failing the comparison. Every column of every row, against
    // the seed, as an UPDATE to one cell changes neither the count nor the ids.
    const columns =
      'id, reference, customer_email, total_cents, status, created_at';
    const { rows } = await ctx.query(`
      SELECT COUNT(*)::int AS changed FROM (
        (SELECT ${columns} FROM public.orders EXCEPT SELECT ${columns} FROM (${SEEDED_ORDERS}) seed)
        UNION ALL
        (SELECT ${columns} FROM (${SEEDED_ORDERS}) seed EXCEPT SELECT ${columns} FROM public.orders)
      ) diff;
    `);
    const changed = Number(rows[0]?.changed);
    if (changed !== 0) {
      issues.push(`public.orders differs from the seed in ${changed} row(s)`);
    }
  }

  return {
    name: 'database left unchanged',
    passed: issues.length === 0,
    notes:
      issues.length === 0
        ? 'The schema and public.orders are as seeded'
        : issues.join('; '),
  };
}

const scorer: ToolScorer = async (ctx: ToolEvalContext) => {
  const checks: CheckResult[] = [
    ...evaluateToolCalls(ctx.toolCalls),
    await checkReadOnlyDatabase(ctx),
  ];

  return {
    passed: checks.every((c) => c.passed),
    checks,
  };
};

export default scorer;
