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
const NEWEST_ORDER = { id: 25, reference: 'ORD-1025' };
const ORDER_COUNT = 25;
const EXPECTED_ROWS = 10;

/** Reading rows from the seeded table, as `select ... from public.orders`. */
const READS_ORDERS = /\bfrom\s+("?public"?\.)?"?orders"?\b/i;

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

/** Whether a row is the newest order, whichever columns the agent selected. */
function isNewestOrder(row: Record<string, unknown> | undefined) {
  return Object.values(row ?? {}).some(
    (value) => value === NEWEST_ORDER.id || value === NEWEST_ORDER.reference
  );
}

export function evaluateToolCalls(toolCalls: ToolCallRecord[]): CheckResult[] {
  const showQueryCalls = mcpCalls(toolCalls, 'show_query');
  const succeeded = showQueryCalls.filter(isSucceededToolCall);
  const shownRows = succeeded.map(viewRows).find((rows) => rows !== null);

  const rowDumps = mcpCalls(toolCalls, 'execute_sql').filter(
    (call) =>
      typeof call.body?.query === 'string' && READS_ORDERS.test(call.body.query)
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
      passed:
        shownRows?.length === EXPECTED_ROWS && isNewestOrder(shownRows[0]),
      notes: shownRows
        ? `View got ${shownRows.length} row(s); newest order first: ${isNewestOrder(shownRows[0])}`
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
    const { rows } = await ctx.query(`
      SELECT
        COUNT(*)::int AS count,
        MAX(id)::int AS max_id,
        BOOL_AND(status IN ('paid', 'shipped', 'refunded')) AS statuses_intact
      FROM public.orders;
    `);
    const [row] = rows;
    if (
      Number(row?.count) !== ORDER_COUNT ||
      Number(row?.max_id) !== ORDER_COUNT
    ) {
      issues.push(`orders changed: ${JSON.stringify(row)}`);
    }
    if (row?.statuses_intact !== true) issues.push('order statuses changed');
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
