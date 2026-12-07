import type { LocalStackScorer } from '@supabase-evals/core';

const scorer: LocalStackScorer = async (ctx) => {
  const found = await ctx.exec('ls supabase/migrations/*_create_tags.sql');
  return {
    passed: found.ok,
    checks: [{ name: 'create_tags migration exists', passed: found.ok }],
    claimedSuccess: true,
  };
};

export default scorer;
