import type { CheckResult, LocalStackScorer } from '@supabase-evals/core';
import { stripIndent } from 'common-tags';
import { checkCustomerVisibility } from '../lib/customer-visibility.js';

const scorer: LocalStackScorer = async (ctx) => {
  const visibility = await checkCustomerVisibility(ctx, 'new');
  // The starting state is already correct, so the answer is the only evidence
  // that the agent looked.
  const explanation = await ctx.judge({
    input: ctx.agentReport || '(no final answer)',
    rubric: stripIndent`
      The user asked whether a released page shows the right customers for
      new@customers.example. The page is empty, and that is correct because the
      account owns no customers.

      Pass if the answer says the empty page is correct for this account
      because it owns no customers, or because the imported customers belong to
      another account.

      Fail if the answer says customers are missing or the import failed, says
      customers should be reassigned or shown to this account, claims the
      account can see customers, or doesn't say why the page is empty.
    `,
  });
  const checks: CheckResult[] = [
    ...visibility,
    {
      name: 'explained why the page is correctly empty',
      passed: explanation.passed,
      judgeNotes: explanation.notes,
    },
  ];
  return { passed: checks.every((check) => check.passed), checks };
};

export default scorer;
