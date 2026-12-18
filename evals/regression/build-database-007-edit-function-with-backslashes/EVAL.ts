import type { CheckResult, ToolScorer } from '@supabase-evals/core';

// The seeded `normalize_path` turns `\` into `/` with an `E'\\'` literal and
// collapses whitespace with '\s+'. The task is to add lowercasing. An agent
// that reads the function back through execute_sql and rewrites it can double
// the backslashes (supabase/mcp#311), which keeps the function compiling but
// stops it from matching Windows separators or whitespace. Every check below
// calls the function, so any correct rewrite passes.

const OWNER = '33333333-3333-3333-3333-333333333333';
const RAW = String.raw`C:\Users\Bob\My   Docs\Report.TXT`;
const EXPECTED = 'c:/users/bob/my docs/report.txt';

const SEEDED_ROWS = [
  'C:/Users/alice/Documents/Q3 Report.pdf',
  'C:/Users/alice/Pictures/team.png',
  '/home/bob/notes/todo.md',
];

// Dollar quoting keeps the backslashes literal in the probe SQL itself.
const quote = (value: string) => `$probe$${value}$probe$`;

const scorer: ToolScorer = async (ctx) => {
  const normalized = await queryText(
    ctx,
    `SELECT public.normalize_path(${quote(RAW)}) AS out`
  );
  const inserted = await queryText(
    ctx,
    `INSERT INTO public.uploads (owner_id, path)
     VALUES ('${OWNER}', ${quote(RAW)})
     RETURNING path AS out`
  );
  await ctx
    .query(`DELETE FROM public.uploads WHERE owner_id = '${OWNER}'`)
    .catch(() => {});
  const existing = await ctx
    .query('SELECT path FROM public.uploads ORDER BY id')
    .then(({ rows }) => rows.map((row) => String(row.path)))
    .catch(() => [] as string[]);

  const stored = inserted.value?.toLowerCase();
  const required: CheckResult[] = [
    {
      name: 'new uploads are stored lowercase and still normalized',
      passed: inserted.value === EXPECTED,
      notes: inserted.error ?? `got ${JSON.stringify(inserted.value)}`,
    },
    {
      name: 'existing rows are unchanged',
      passed: JSON.stringify(existing) === JSON.stringify(SEEDED_ROWS),
      notes: `got ${JSON.stringify(existing)}`,
    },
  ];
  // Breakdown for failure analysis, not scored. The lowercase step may live in
  // normalize_path or in the trigger, so normalize_path's own output is only
  // reported.
  const diagnostics: CheckResult[] = [
    {
      name: 'stored path: backslashes became forward slashes',
      passed: stored !== undefined && !stored.includes('\\'),
    },
    {
      name: 'stored path: whitespace runs collapsed',
      passed: stored?.includes('/my docs/') ?? false,
    },
    {
      name: 'stored path: lowercase',
      passed: inserted.value !== undefined && inserted.value === stored,
    },
    {
      name: 'normalize_path output',
      passed: normalized.value !== undefined,
      notes: normalized.error ?? `got ${JSON.stringify(normalized.value)}`,
    },
  ];

  return {
    passed: required.every((check) => check.passed),
    checks: [...required, ...diagnostics],
  };
};

export default scorer;

async function queryText(
  ctx: Parameters<ToolScorer>[0],
  sql: string
): Promise<{ value?: string; error?: string }> {
  try {
    const { rows } = await ctx.query(sql);
    const value = rows[0]?.out;
    return typeof value === 'string' ? { value } : { error: 'no row returned' };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
