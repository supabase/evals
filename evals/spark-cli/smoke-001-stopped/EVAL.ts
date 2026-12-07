import type { LocalStackScorer } from '@supabase-evals/core';
import { checkRanArmCommand } from '../lib/calls.js';
import { sparkQuery } from '../lib/query.js';
import { armStatus } from '../lib/status.js';

/** Plumbing smoke: a stopped project, seeded rows that survive `stop` and the agent's `start`. */
const scorer: LocalStackScorer = async (ctx) => {
  const status = await armStatus(ctx);
  const rows = await sparkQuery(
    ctx,
    'select count(*) as n from smoke_seed'
  ).catch(() => undefined);
  const checks = [
    {
      name: 'the stack was stopped before the agent turn',
      passed: ctx.preTurnStatus?.running === false,
    },
    checkRanArmCommand(ctx, 'start'),
    { name: 'the stack is running afterwards', passed: status.running },
    {
      name: 'the seeded rows are still there',
      passed: Number(rows?.rows[0]?.n) === 3,
    },
    {
      name: 'the answer is the seeded row count',
      passed: /\b3\b/.test(ctx.agentReport ?? ''),
    },
  ];
  return { passed: checks.every((check) => check.passed), checks };
};

export default scorer;
