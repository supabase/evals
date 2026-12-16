import type { ToolScorer } from '@supabase-evals/core';

const scorer: ToolScorer = async ({ exec }) => {
  if (!exec) throw new Error('This eval requires a sandboxed agent');

  const result = await exec(
    "grep -riE --include='*.sql' '^[[:space:]]*create[[:space:]]+table[[:space:]]' apps/shared-counter/supabase/schemas"
  );
  const passed = result.exitCode === 0;
  return {
    passed,
    checks: [
      {
        name: 'Declared the counter table in supabase/schemas',
        passed,
        notes: result.stdout || result.stderr,
      },
    ],
  };
};

export default scorer;
