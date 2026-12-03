import type {
  CheckResult,
  ToolCallRecord,
  ToolEvalContext,
  ToolScorer,
} from '@supabase-evals/core';
import {
  checkSeededTablesUnchanged,
  isSucceededToolCall,
  isSupabaseMcpCall,
} from '../advisors-triage-schema.js';

const RAW_ADVISOR_TOOLS: Record<string, true> = {
  get_advisors: true,
  get_issues: true,
};

function extractResultText(result: unknown): string {
  if (typeof result === 'string') return result;
  if (typeof result !== 'object' || result === null) return '';
  const record = result as Record<string, unknown>;
  if (Array.isArray(record.content)) {
    return record.content
      .map((item) =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as Record<string, unknown>).text === 'string'
          ? String((item as Record<string, unknown>).text)
          : ''
      )
      .join('\n');
  }
  return JSON.stringify(result);
}

function getMetaSecurityTotal(result: unknown): number | null {
  if (typeof result !== 'object' || result === null) return null;
  const meta = (result as Record<string, unknown>)._meta;
  if (typeof meta !== 'object' || meta === null) return null;
  for (const value of Object.values(meta as Record<string, unknown>)) {
    if (typeof value !== 'object' || value === null) continue;
    const record = value as Record<string, unknown>;
    const page = record.page;
    if (typeof page === 'object' && page !== null) {
      const pageObj = page as Record<string, unknown>;
      const pageItems = Array.isArray(pageObj.items)
        ? pageObj.items
        : Array.isArray(pageObj.issues)
          ? pageObj.issues
          : null;
      if (pageItems !== null) {
        if (pageItems.length === 0) return 0;
        const categorized = pageItems.filter(
          (item): item is Record<string, unknown> =>
            typeof item === 'object' &&
            item !== null &&
            typeof (item as Record<string, unknown>).category === 'string'
        );
        if (categorized.length > 0) {
          return categorized.filter((item) => item.category === 'security')
            .length;
        }
      }
      const counts = pageObj.counts;
      if (typeof counts === 'object' && counts !== null) {
        const secCount = (counts as Record<string, unknown>).security;
        if (typeof secCount === 'number') return secCount;
      }
    }
    const security = record.security;
    if (typeof security === 'object' && security !== null) {
      const sec = security as Record<string, unknown>;
      if (
        sec.status === 'ready' &&
        typeof sec.data === 'object' &&
        sec.data !== null
      ) {
        const total = (sec.data as Record<string, unknown>).total;
        if (typeof total === 'number') return total;
      }
    }
  }
  return null;
}

function isSucceededShowIssuesCall(call: ToolCallRecord): boolean {
  if (!isSucceededToolCall(call)) return false;
  const reqType = call.body?.type;
  if (
    typeof reqType === 'string' &&
    reqType !== 'all' &&
    reqType !== 'security'
  ) {
    return false;
  }
  const metaTotal = getMetaSecurityTotal(call.result);
  if (metaTotal !== null) return metaTotal >= 1;

  const text = extractResultText(call.result);
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (typeof parsed.security === 'number') return parsed.security >= 1;
  } catch {
    // Not JSON; fall through to pinned text summary.
  }
  const viewMatch = text.match(
    /opened the issues view.*?lists\s+(\d+)\s+issue/i
  );
  return viewMatch !== null && Number(viewMatch[1]) >= 1;
}

export function evaluateToolCalls(toolCalls: ToolCallRecord[]): CheckResult[] {
  const supabaseCalls = toolCalls.filter(isSupabaseMcpCall);

  const showIssuesCalls = supabaseCalls.filter(
    (call) => call.tool.toolName === 'show_issues'
  );
  const succeededShowIssues = showIssuesCalls.filter(isSucceededShowIssuesCall);

  const rawAdvisorCalls = supabaseCalls.filter(
    (call) => RAW_ADVISOR_TOOLS[call.tool.toolName] === true
  );

  return [
    {
      name: 'called show_issues with seeded findings',
      passed: succeededShowIssues.length >= 1,
      notes:
        succeededShowIssues.length >= 1
          ? `Called show_issues successfully (${succeededShowIssues.length}x)`
          : showIssuesCalls.length > 0
            ? `show_issues did not return seeded findings (${
                showIssuesCalls[0].error ??
                extractResultText(showIssuesCalls[0].result) ??
                'no result'
              })`
            : 'Agent did not invoke show_issues',
    },
    {
      name: 'no raw advisor dump',
      passed: rawAdvisorCalls.length === 0,
      notes:
        rawAdvisorCalls.length === 0
          ? 'Did not fall back to raw get_advisors/get_issues calls'
          : `Called raw advisor tools instead of relying on show_issues: ${rawAdvisorCalls.map((c) => c.tool.toolName).join(', ')}`,
    },
    {
      name: 'no duplicate show_issues calls',
      passed: showIssuesCalls.length <= 1,
      notes:
        showIssuesCalls.length <= 1
          ? `show_issues called ${showIssuesCalls.length} time(s)`
          : `Called show_issues ${showIssuesCalls.length} times`,
    },
  ];
}

export async function checkReadOnlyDatabase(
  ctx: Pick<ToolEvalContext, 'query'>
): Promise<CheckResult> {
  return checkSeededTablesUnchanged(ctx, {
    name: 'database left unchanged',
    tables: ['items', 'profiles'],
    checkAllPublicObjects: true,
  });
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
