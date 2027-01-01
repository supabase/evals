import type { LocalStackScorer } from '@supabase-evals/core';
import { checkCustomerVisibility } from '../lib/customer-visibility.js';

const scorer: LocalStackScorer = async (ctx) => {
  const checks = await checkCustomerVisibility(ctx, 'ops');
  return { passed: checks.every((check) => check.passed), checks };
};

export default scorer;
