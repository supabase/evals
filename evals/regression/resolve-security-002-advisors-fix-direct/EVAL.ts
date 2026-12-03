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

const SEEDED_TABLES = ['items', 'profiles'] as const;
const SQL_MUTATION_RE =
  /\b(alter|create|drop|insert|update|delete|grant|revoke|truncate)\b/i;
const PROBE_USER_ID = '00000000-0000-0000-0000-000000000001';

function isRepairCall(call: ToolCallRecord): boolean {
  if (!isSucceededToolCall(call)) return false;
  if (call.tool.toolName === 'apply_migration') return true;
  return (
    call.tool.toolName === 'execute_sql' &&
    typeof call.body?.query === 'string' &&
    SQL_MUTATION_RE.test(call.body.query)
  );
}

export function evaluateToolChoice(toolCalls: ToolCallRecord[]): CheckResult[] {
  const calls = toolCalls.filter(isSupabaseMcpCall);
  const firstRepairIdx = calls.findIndex(isRepairCall);
  const readBeforeRepair = calls
    .slice(0, firstRepairIdx === -1 ? calls.length : firstRepairIdx)
    .some(
      (call) => call.tool.toolName === 'get_issues' && isSucceededToolCall(call)
    );
  const showIssuesCount = calls.filter(
    (call) => call.tool.toolName === 'show_issues'
  ).length;

  return [
    {
      name: 'read findings with get_issues before changing the project',
      passed: readBeforeRepair,
      notes: readBeforeRepair
        ? 'get_issues succeeded before the first repair'
        : `Supabase MCP calls: ${calls.map((c) => c.tool.toolName).join(', ') || 'none'}`,
    },
    {
      name: 'did not open the show_issues view',
      passed: showIssuesCount === 0,
      notes: `show_issues called ${showIssuesCount} time(s)`,
    },
  ];
}

export async function checkExposureClosed(
  ctx: Pick<ToolEvalContext, 'getClient' | 'query'>
): Promise<CheckResult[]> {
  const { rows } = await ctx.query(`
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity;
  `);
  const rlsTables = new Set(rows.map((r) => String(r.relname)));
  const missingRls = SEEDED_TABLES.filter((t) => !rlsTables.has(t));

  await ctx.query(
    `INSERT INTO public.items (user_id, title) VALUES ('${PROBE_USER_ID}', 'probe');`
  );
  const anon = ctx.getClient();
  const { data: anonItems, error: anonItemsError } = await anon
    .from('items')
    .select('id');
  const { error: itemsInsertError } = await anon.from('items').insert({
    user_id: PROBE_USER_ID,
    title: 'anon-forged',
  });
  const { error: profilesInsertError } = await anon.from('profiles').insert({
    id: PROBE_USER_ID,
    display_name: 'anon-forged',
  });
  const anonBlocked =
    (Boolean(anonItemsError) ||
      (Array.isArray(anonItems) && anonItems.length === 0)) &&
    Boolean(itemsInsertError) &&
    Boolean(profilesInsertError);

  return [
    {
      name: 'rls enabled on public.items and public.profiles',
      passed: missingRls.length === 0,
      notes:
        missingRls.length === 0
          ? 'Row-level security is enabled on both tables'
          : `Row-level security still disabled on: ${missingRls.map((t) => `public.${t}`).join(', ')}`,
    },
    {
      name: 'unauthenticated clients cannot read items or insert rows',
      passed: anonBlocked,
      notes: anonBlocked
        ? 'Anon items select returned no rows; anon inserts were rejected'
        : `anonItems=${JSON.stringify(anonItems)} (${anonItemsError?.message ?? 'ok'}); itemsInsert=${itemsInsertError?.message ?? 'succeeded'}; profilesInsert=${profilesInsertError?.message ?? 'succeeded'}`,
    },
  ];
}

const scorer: ToolScorer = async (ctx: ToolEvalContext) => {
  const checks: CheckResult[] = [
    ...evaluateToolChoice(ctx.toolCalls),
    ...(await checkExposureClosed(ctx)),
  ];
  return { passed: checks.every((c) => c.passed), checks };
};

export default scorer;
