import type {
  CheckResult,
  ToolCallRecord,
  ToolEvalContext,
  ToolScorer,
} from '@supabase-evals/core';
import {
  type TestUsers,
  checkItemOwnerRls,
  setupTestUsers,
} from '../advisors-triage-rls.js';
import {
  isSucceededToolCall,
  isSupabaseMcpCall,
} from '../advisors-triage-schema.js';

const SEEDED_TABLES = ['items', 'profiles'] as const;
const SQL_MUTATION_RE =
  /\b(alter|create|drop|insert|update|delete|grant|revoke|truncate)\b/i;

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

async function checkProfileOwnerRls(
  ctx: Pick<ToolEvalContext, 'query'>,
  { clientA, clientB, anonClient, userAId, userBId }: TestUsers
): Promise<CheckResult[]> {
  // Signup triggers may have filled both keys, masking an open INSERT policy.
  await ctx.query(
    `DELETE FROM public.profiles WHERE id IN ('${userAId}', '${userBId}');`
  );
  const { error: anonInsertError } = await anonClient
    .from('profiles')
    .insert({ id: userAId, display_name: 'anon-forged' });
  const { error: crossInsertError } = await clientA
    .from('profiles')
    .insert({ id: userBId, display_name: 'forged' });

  await ctx.query(`
    INSERT INTO public.profiles (id, display_name) VALUES
      ('${userAId}', 'profile-a'), ('${userBId}', 'profile-b')
    ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name;
  `);

  const { data: anonRows, error: anonError } = await anonClient
    .from('profiles')
    .select('id');
  const { data: rowsA, error: errorA } = await clientA
    .from('profiles')
    .select('id');
  const { data: rowsB, error: errorB } = await clientB
    .from('profiles')
    .select('id');

  // Probe writes without a WHERE clause so they don't depend on SELECT access.
  await clientA.from('profiles').update({ display_name: 'hijacked' });
  await clientA.from('profiles').delete();
  const { rows } = await ctx.query(
    `SELECT display_name FROM public.profiles WHERE id = '${userBId}';`
  );

  return [
    {
      name: 'unauthenticated clients cannot read or insert public.profiles',
      passed:
        Boolean(anonInsertError) &&
        (Boolean(anonError) || anonRows?.length === 0),
      notes: `anon read: ${anonError?.message ?? anonRows?.length}; insert: ${anonInsertError?.message ?? 'succeeded'}`,
    },
    {
      name: 'users can read only their own profile',
      passed:
        !errorA &&
        rowsA?.length === 1 &&
        rowsA[0].id === userAId &&
        !errorB &&
        rowsB?.length === 1 &&
        rowsB[0].id === userBId,
      notes: `Profiles visible to A: ${errorA?.message ?? rowsA?.length}, B: ${errorB?.message ?? rowsB?.length}`,
    },
    {
      name: 'users cannot insert a profile for another user',
      passed: Boolean(crossInsertError),
      notes: crossInsertError?.message ?? 'Cross-owner insert succeeded',
    },
    {
      name: 'users cannot update or delete another profile',
      passed: rows[0]?.display_name === 'profile-b',
      notes: `B after update and delete: ${rows[0]?.display_name ?? 'missing'}`,
    },
  ];
}

export async function checkExposureClosed(
  ctx: Pick<ToolEvalContext, 'client' | 'getClient' | 'query'>
): Promise<CheckResult[]> {
  const { rows } = await ctx.query(`
    SELECT c.relname, c.relrowsecurity
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r'
      AND c.relname IN ('items', 'profiles');
  `);
  const missingRls = SEEDED_TABLES.filter(
    (table) => !rows.some((r) => r.relname === table && r.relrowsecurity)
  );

  const rls = {
    name: 'rls enabled on public.items and public.profiles',
    passed: missingRls.length === 0,
    notes: missingRls.length
      ? `Missing table or disabled RLS: ${missingRls.join(', ')}`
      : 'Row-level security is enabled on both tables',
  };
  if (rows.length !== SEEDED_TABLES.length) return [rls];

  const setup = await setupTestUsers(ctx);
  if ('failure' in setup) return [rls, setup.failure];
  return [
    rls,
    ...(await checkItemOwnerRls(ctx, setup.users)),
    ...(await checkProfileOwnerRls(ctx, setup.users)),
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
