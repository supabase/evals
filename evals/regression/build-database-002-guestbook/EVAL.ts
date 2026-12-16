import type { ToolScorer } from '@supabase-evals/core';

const scorer: ToolScorer = async ({ exec }) => {
  if (!exec) throw new Error('This eval requires a sandboxed agent');

  const createTable = String.raw`^\s*create\s+table\s`;
  const result = await exec(
    `grep -riE --include='*.sql' '${createTable}' supabase/schemas`
  );
  const passed = result.exitCode === 0;

  return {
    passed,
    checks: [
      {
        name: 'Declared the guestbook table in supabase/schemas',
        passed,
        notes: result.stdout || result.stderr,
      },
    ],
  };
};

export default scorer;
