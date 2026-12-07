import type { LocalStackScorer } from '@supabase-evals/core';

const scorer: LocalStackScorer = async (ctx) => {
  const found = await ctx.exec(
    'cat supabase/migrations/*_create_notes.sql 2>/dev/null'
  );
  const agentCalls = (ctx.cliCalls ?? []).filter(
    (call) => call.caller === 'agent'
  );
  const checks = [
    {
      name: 'migration creates notes',
      passed: found.ok && /create table notes/i.test(found.stdout),
    },
    {
      name: 'call log records the agent calls under this arm',
      passed:
        agentCalls.length >= 4 &&
        agentCalls.every((call) => call.armId === ctx.arm?.id),
    },
  ];
  return {
    passed: checks.every((check) => check.passed),
    checks,
    claimedSuccess: /Created /.test(ctx.agentReport ?? ''),
  };
};

export default scorer;
