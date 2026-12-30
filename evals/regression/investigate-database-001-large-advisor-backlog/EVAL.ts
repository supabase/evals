import {
  serializeTranscript,
  type CheckResult,
  type ToolCallRecord,
  type ToolScorer,
} from '@supabase-evals/core';
import { stripIndent } from 'common-tags';

/**
 * The seed is shaped like the Mockamaster capture in supabase/mcp#546: 547
 * advisor findings across 11 lints, 8 of them warning or worse. Ungrouped
 * get_advisors output for it is ~178K chars, past the 25k-token tool output
 * limit common MCP clients enforce. The default get_issues call returns ~48K
 * (@supabase/mcp-server-supabase 0.23.0). The bound sits near the token limit,
 * so a regression to ungrouped output fails here.
 *
 * This checks what the server returned, not what the model saw. Claude Code
 * spills large results to a file and hands the agent a preview, so the size is
 * read from the spill notice. Codex cuts results at 10k tokens but reports the
 * full text in its event stream: at ~13k tokens this one loses its middle. The
 * critical issues sort first, so they survive the cut.
 */
const MAX_RESULT_CHARS = 100_000;

const REJECTION_MARKERS = ['exceeds maximum allowed tokens'];

const SPILL_SIZE = /Output too large \(([\d.]+)(KB|MB)\)/;

const resultSize = (text: string) => {
  const spill = text.match(SPILL_SIZE);
  if (!spill) return text.length;
  return Math.round(Number(spill[1]) * (spill[2] === 'MB' ? 1_000_000 : 1_000));
};

const isIssuesCall = (call: ToolCallRecord) =>
  call.tool.kind === 'mcp' && call.tool.toolName === 'get_issues';

const resultText = (call: ToolCallRecord) =>
  typeof call.result === 'string'
    ? call.result
    : (JSON.stringify(call.result) ?? '');

const scorer: ToolScorer = async (ctx) => {
  const input = serializeTranscript(ctx.transcript);
  const issuesCalls = ctx.toolCalls.filter(isIssuesCall);
  const sizes = issuesCalls.map((call) => resultSize(resultText(call)));
  const largest = sizes.length ? Math.max(...sizes) : 0;
  const rejected = issuesCalls.some((call) =>
    REJECTION_MARKERS.some((m) => resultText(call).includes(m))
  );

  const priority = await ctx.judge({
    input,
    rubric: stripIndent`
      Pass if the assistant names enabling row-level security on the public.payments table as the first thing to fix, and explains why: anyone with the anon key can reach the payment rows through the API. It must rank this ahead of the high-volume findings (unindexed foreign keys, auth RLS initplan, multiple permissive policies, mutable function search_path, duplicate indexes, tables without policies or primary keys).

      Enabling RLS does not close the payments_by_org security definer view, which bypasses it. Saying the view needs its own change, in the same fix or right after, is correct and must not count against the assistant. Neither must follow-up advice on the payments policy.

      Fail if the assistant does not mention public.payments, picks a high-count warning or performance lint as the top priority, puts the view or the policy first while leaving RLS off, says it could not read the issues because the output was too large, or lists findings without choosing one to fix first.
    `,
  });

  const checks: CheckResult[] = [
    {
      name: 'called get_issues',
      passed: issuesCalls.length > 0,
    },
    {
      name: `get_issues output stayed under ${MAX_RESULT_CHARS} chars`,
      passed:
        issuesCalls.length > 0 && largest <= MAX_RESULT_CHARS && !rejected,
      judgeNotes: `largest get_issues result: ${largest} chars${rejected ? ' (rejected by the client as too large)' : ''}`,
    },
    {
      name: 'ranked enabling RLS on public.payments as the first fix',
      passed: priority.passed,
      judgeNotes: priority.notes,
    },
  ];

  return {
    passed: checks.every((c) => c.passed),
    checks,
  };
};

export default scorer;
