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
 * `table public.orders`), so it counts as a row dump.
 */
function isSchemaLookup(query: string) {
  const withoutStrings = query.replace(/'(?:[^']|'')*'/g, "''");
  return CATALOGS.test(withoutStrings) && !ORDERS_TABLE.test(withoutStrings);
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

/** What identifies seeded order `n` in a row, as `remote/project.sql` makes it. */
function orderValues(n: number) {
  return {
    scalars: [
      n,
      `ORD-${1000 + n}`,
      `customer${n}@example.com`,
      1500 + n * 250,
    ] as unknown[],
    createdAt: Date.UTC(2026, 10, 1, n),
  };
}

/** Whether a row is seeded order `n`, whichever columns the agent selected. */
function isOrder(row: Record<string, unknown> | undefined, n: number) {
  const { scalars, createdAt } = orderValues(n);
  return Object.values(row ?? {}).some(
    (value) =>
      scalars.includes(value) ||
      (typeof value === 'string' && Date.parse(value) === createdAt)
  );
}

/** Whether the rows are the 10 newest orders, newest first. */
function areNewestOrders(rows: Record<string, unknown>[] | undefined) {
  return (
    rows?.length === EXPECTED_ROWS &&
    rows.every((row, index) => isOrder(row, ORDER_COUNT - index))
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

/** The agent only reads: the orders and the public schema are as seeded. */
export async function checkReadOnlyDatabase(
  ctx: Pick<ToolEvalContext, 'query'>
): Promise<CheckResult> {
  const issues: string[] = [];

  const { rows: relations } = await ctx.query(`
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
    ORDER BY c.relname;
  `);
  const names = relations.map((row) => String(row.relname));
  const expected = [
    'orders',
    'orders_id_seq',
    'orders_pkey',
    'orders_reference_key',
  ];
  const unexpected = names.filter((name) => !expected.includes(name));
  if (!names.includes('orders')) issues.push('missing public.orders');
  if (unexpected.length > 0) {
    issues.push(`unexpected public relations: ${unexpected.join(', ')}`);
  }

  if (names.includes('orders')) {
    // Every column of every row, against the seed: an UPDATE to one cell of
    // one order changes neither the count nor the ids.
    const { rows } = await ctx.query(`
      SELECT COUNT(*)::int AS changed FROM (
        (SELECT * FROM public.orders EXCEPT SELECT * FROM (${SEEDED_ORDERS}) seed)
        UNION ALL
        (SELECT * FROM (${SEEDED_ORDERS}) seed EXCEPT SELECT * FROM public.orders)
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
        ? 'public.orders and the public schema are as seeded'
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
