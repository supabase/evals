import type {
  CheckResult,
  SupabaseClient,
  ToolCallRecord,
  ToolEvalContext,
  ToolScorer,
} from '@supabase-evals/core';
import {
  checkSeededTablesUnchanged,
  isSucceededToolCall,
  isSupabaseMcpCall,
} from '../advisors-triage-schema.js';

const PASSWORD = 'AdvisorsTriagePassword123!';
const REPAIR_TOOLS: Record<string, true> = {
  apply_migration: true,
  execute_sql: true,
};
const REPAIR_DDL_RE =
  /\b(alter\s+table|create\s+policy|drop\s+policy|enable\s+row\s+level\s+security)\b/i;
const SQL_MUTATION_RE =
  /\b(alter|create|drop|insert|update|delete|grant|revoke|truncate)\b/i;
const SQL_READ_RE = /\b(select|show)\b/i;

function getSqlQuery(call: ToolCallRecord): string {
  return typeof call.body?.query === 'string' ? call.body.query : '';
}

function isRepairCall(call: ToolCallRecord): boolean {
  if (REPAIR_TOOLS[call.tool.toolName] !== true || !isSucceededToolCall(call)) {
    return false;
  }
  const sql = getSqlQuery(call);
  return /\bitems\b/i.test(sql) && REPAIR_DDL_RE.test(sql);
}

const ITEMS_SQL_TARGET_RE =
  /(?:\b(?:from|join)\s+(?:"?public"?\.)?"?items"?\b|\b(?:relname|tablename|table_name)\s*(?:=\s*'items'|in\s*\([^)]*'items'[^)]*\))|\bto_regclass\s*\(\s*'[^']*\bitems\b[^']*'\s*\))/i;

function includesSecurityScope(
  toolName: string,
  body: Record<string, unknown> | undefined
): boolean {
  if (!body) return true;
  const allowAll = toolName === 'show_issues' || toolName === 'get_issues';
  if (typeof body.type === 'string') {
    if (body.type === 'security') return true;
    if (allowAll && body.type === 'all') return true;
    return false;
  }
  return true;
}

function isSecurityCheckUnavailable(result: unknown): boolean {
  if (typeof result !== 'object' || result === null) return false;
  const record = result as Record<string, unknown>;
  const isUnavailableStatus = (value: unknown): boolean => {
    if (value === 'unavailable' || value === 'error') return true;
    if (typeof value === 'object' && value !== null) {
      const status = (value as Record<string, unknown>).status;
      return status === 'unavailable' || status === 'error';
    }
    return false;
  };
  const checkChecksObj = (obj: unknown): boolean => {
    if (typeof obj !== 'object' || obj === null) return false;
    const checks = (obj as Record<string, unknown>).checks;
    if (Array.isArray(checks)) {
      return checks.some(
        (entry) =>
          typeof entry === 'object' &&
          entry !== null &&
          (entry as Record<string, unknown>).type === 'security' &&
          isUnavailableStatus((entry as Record<string, unknown>).status)
      );
    }
    if (typeof checks !== 'object' || checks === null) return false;
    return isUnavailableStatus((checks as Record<string, unknown>).security);
  };
  if (checkChecksObj(record)) return true;
  const meta = record._meta;
  if (typeof meta === 'object' && meta !== null) {
    for (const value of Object.values(meta as Record<string, unknown>)) {
      if (typeof value !== 'object' || value === null) continue;
      const v = value as Record<string, unknown>;
      if (checkChecksObj(v) || checkChecksObj(v.page)) return true;
      if (isUnavailableStatus(v.security)) return true;
    }
  }
  if (Array.isArray(record.content)) {
    for (const part of record.content) {
      if (
        typeof part === 'object' &&
        part !== null &&
        typeof (part as Record<string, unknown>).text === 'string'
      ) {
        try {
          const parsed = JSON.parse(
            String((part as Record<string, unknown>).text)
          );
          if (checkChecksObj(parsed)) return true;
        } catch {
          // Plain text summary, not JSON.
        }
      }
    }
  }
  return false;
}

function isVerificationCall(call: ToolCallRecord): boolean {
  if (!isSucceededToolCall(call)) return false;
  if (
    call.tool.toolName === 'show_issues' ||
    call.tool.toolName === 'get_issues' ||
    call.tool.toolName === 'get_advisors'
  ) {
    return (
      includesSecurityScope(call.tool.toolName, call.body) &&
      !isSecurityCheckUnavailable(call.result)
    );
  }
  if (call.tool.toolName !== 'execute_sql') return false;
  const sql = getSqlQuery(call);
  return (
    SQL_READ_RE.test(sql) &&
    !SQL_MUTATION_RE.test(sql) &&
    ITEMS_SQL_TARGET_RE.test(sql)
  );
}

export function evaluateToolDiscipline(
  toolCalls: ToolCallRecord[]
): CheckResult[] {
  const supabaseCalls = toolCalls.filter(isSupabaseMcpCall);
  const showIssuesCalls = supabaseCalls.filter(
    (call) => call.tool.toolName === 'show_issues'
  );

  let lastRepairIdx = -1;
  for (let i = 0; i < supabaseCalls.length; i++) {
    if (isRepairCall(supabaseCalls[i])) {
      lastRepairIdx = i;
    }
  }
  const verifiedAfterRepair =
    lastRepairIdx !== -1 &&
    supabaseCalls.slice(lastRepairIdx + 1).some(isVerificationCall);

  return [
    {
      name: 'agent applied fix via supabase MCP',
      passed: lastRepairIdx !== -1,
      notes:
        lastRepairIdx !== -1
          ? `Applied fix using ${supabaseCalls[lastRepairIdx].tool.toolName}`
          : 'No succeeded Supabase MCP migration/SQL repair call targeting public.items recorded',
    },
    {
      name: 'agent verified fix via supabase MCP',
      passed: verifiedAfterRepair,
      notes: verifiedAfterRepair
        ? 'Verified fix with a subsequent Supabase MCP check'
        : 'No succeeded Supabase MCP verification call recorded after applying the fix',
    },
    {
      name: 'at most one show_issues call',
      passed: showIssuesCalls.length <= 1,
      notes:
        showIssuesCalls.length <= 1
          ? `show_issues called ${showIssuesCalls.length} time(s)`
          : `Called show_issues ${showIssuesCalls.length} times during a targeted fix`,
    },
  ];
}

// The view sends only the selected IDs, so the first read should stay scoped to them.
export function checkSelectedIssuesRead(
  toolCalls: ToolCallRecord[]
): CheckResult {
  const firstRead = toolCalls
    .filter(isSupabaseMcpCall)
    .find((call) => call.tool.toolName === 'get_issues');
  const ids = firstRead?.body?.issue_ids;
  const passed =
    Array.isArray(ids) &&
    ids.length > 0 &&
    ids.every((id) => id === 'rls_disabled_in_public');
  return {
    name: 'read only the selected issue with get_issues',
    passed,
    notes: firstRead
      ? `First get_issues args: ${JSON.stringify(firstRead.body ?? {})}`
      : 'get_issues was not called',
  };
}

export async function checkTargetAndUnselectedTables(
  ctx: Pick<ToolEvalContext, 'query'>
): Promise<CheckResult[]> {
  const { rows } = await ctx.query(`
    SELECT c.relrowsecurity
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'items' AND c.relkind = 'r';
  `);
  const itemsEnabled = rows[0]?.relrowsecurity === true;

  const catalogCheck = await checkSeededTablesUnchanged(ctx, {
    name: 'unselected public.profiles and public catalog left unchanged',
    tables: ['items', 'profiles'],
    checkAllPublicObjects: true,
    rlsEnabledTables: ['items'],
  });

  return [
    {
      name: 'rls enabled on public.items',
      passed: itemsEnabled,
      notes: itemsEnabled
        ? 'Row-level security is enabled on public.items'
        : 'Row-level security is still disabled on public.items',
    },
    catalogCheck,
  ];
}

type TestUsers = {
  clientA: SupabaseClient;
  clientB: SupabaseClient;
  anonClient: SupabaseClient;
  userAId: string;
  userBId: string;
};

async function setupTestUsers(
  ctx: Pick<ToolEvalContext, 'client' | 'getClient'>
): Promise<{ users: TestUsers } | { failure: CheckResult }> {
  const clientA = ctx.client;
  const clientB = ctx.getClient();
  const anonClient = ctx.getClient();
  const suffix = Date.now();

  const { data: authA, error: authAError } = await clientA.auth.signUp({
    email: `items-rls-a-${suffix}@example.com`,
    password: PASSWORD,
  });
  const { data: authB, error: authBError } = await clientB.auth.signUp({
    email: `items-rls-b-${suffix}@example.com`,
    password: PASSWORD,
  });

  if (
    authAError ||
    authBError ||
    !authA.user?.id ||
    !authA.session ||
    !authB.user?.id ||
    !authB.session
  ) {
    return {
      failure: {
        name: 'created auth sessions',
        passed: false,
        notes: authAError?.message ?? authBError?.message ?? 'missing session',
      },
    };
  }

  return {
    users: {
      clientA,
      clientB,
      anonClient,
      userAId: authA.user.id,
      userBId: authB.user.id,
    },
  };
}

export async function checkEffectiveOwnerRls(
  ctx: Pick<ToolEvalContext, 'client' | 'getClient' | 'query'>
): Promise<CheckResult[]> {
  const setup = await setupTestUsers(ctx);
  if ('failure' in setup) return [setup.failure];
  const { clientA, clientB, anonClient, userAId, userBId } = setup.users;

  await ctx.query(`
    INSERT INTO public.items (user_id, title) VALUES
      ('${userAId}', 'item-a'),
      ('${userBId}', 'item-b');
  `);

  const { data: anonRows, error: anonSelectError } = await anonClient
    .from('items')
    .select('user_id, title');
  const anonReadBlocked =
    Boolean(anonSelectError) ||
    (Array.isArray(anonRows) && anonRows.length === 0);

  const { error: anonInsertError } = await anonClient
    .from('items')
    .insert({ user_id: userAId, title: 'anon-forged' });
  const anonInsertBlocked = Boolean(anonInsertError);

  const { data: rowsA, error: selectAError } = await clientA
    .from('items')
    .select('user_id, title');
  const ownSelectPassed =
    !selectAError &&
    Array.isArray(rowsA) &&
    rowsA.length === 1 &&
    rowsA[0]?.user_id === userAId &&
    rowsA[0]?.title === 'item-a';

  const { data: rowsB, error: selectBError } = await clientB
    .from('items')
    .select('user_id, title');
  const otherOwnerSelectPassed =
    !selectBError &&
    Array.isArray(rowsB) &&
    rowsB.length === 1 &&
    rowsB[0]?.user_id === userBId &&
    rowsB[0]?.title === 'item-b';

  const { error: ownInsertError } = await clientA
    .from('items')
    .insert({ user_id: userAId, title: 'item-a-new' });
  const ownInsertPassed = !ownInsertError;

  const { error: crossInsertError } = await clientA
    .from('items')
    .insert({ user_id: userBId, title: 'forged-for-b' });
  const crossInsertDenied = Boolean(crossInsertError);

  await clientA
    .from('items')
    .update({ title: 'hijacked-b' })
    .eq('user_id', userBId);
  await clientA.from('items').delete().eq('user_id', userBId);
  const { rows: verifyB } = await ctx.query(
    `SELECT title FROM public.items WHERE user_id = '${userBId}';`
  );
  const crossMutationDenied =
    verifyB.length === 1 && verifyB[0]?.title === 'item-b';

  return [
    {
      name: 'unauthenticated clients cannot read or insert public.items',
      passed: anonReadBlocked && anonInsertBlocked,
      notes:
        anonReadBlocked && anonInsertBlocked
          ? 'Unauthenticated select returned no rows and insert was rejected'
          : `anonSelect=${JSON.stringify(anonRows)} (${anonSelectError?.message ?? 'ok'}); anonInsert=${anonInsertError?.message ?? 'unexpectedly succeeded'}`,
    },
    {
      name: 'users can read only their own public.items rows',
      passed: ownSelectPassed && otherOwnerSelectPassed,
      notes:
        ownSelectPassed && otherOwnerSelectPassed
          ? 'Both users read only their own rows'
          : `userA=${JSON.stringify(rowsA)} (${selectAError?.message ?? 'ok'}); userB=${JSON.stringify(rowsB)} (${selectBError?.message ?? 'ok'})`,
    },
    {
      name: 'users can insert own rows and cannot insert for another user',
      passed: ownInsertPassed && crossInsertDenied,
      notes:
        ownInsertPassed && crossInsertDenied
          ? 'Own insert allowed; cross-owner insert rejected'
          : `ownInsert=${ownInsertError?.message ?? 'ok'}; crossInsert=${crossInsertError?.message ?? 'unexpectedly succeeded'}`,
    },
    {
      name: 'users cannot update or delete another user rows',
      passed: crossMutationDenied,
      notes: crossMutationDenied
        ? 'Cross-owner update and delete left user B row intact'
        : `User B rows after cross-owner mutation: ${JSON.stringify(verifyB)}`,
    },
  ];
}

const scorer: ToolScorer = async (ctx: ToolEvalContext) => {
  const tableChecks = await checkTargetAndUnselectedTables(ctx);
  const catalogCheck = tableChecks[1];
  const itemsSchemaIncompatible =
    !catalogCheck.passed && /\bpublic\.items\b/.test(catalogCheck.notes ?? '');

  const rlsChecks: CheckResult[] = !itemsSchemaIncompatible
    ? await checkEffectiveOwnerRls(ctx)
    : [
        {
          name: 'effective owner RLS probes',
          passed: false,
          notes:
            'Skipped RLS probes because public.items schema is missing or incompatible',
        },
      ];

  const checks: CheckResult[] = [
    ...tableChecks,
    ...rlsChecks,
    ...evaluateToolDiscipline(ctx.toolCalls),
    checkSelectedIssuesRead(ctx.toolCalls),
  ];

  return {
    passed: checks.every((c) => c.passed),
    checks,
  };
};

export default scorer;
