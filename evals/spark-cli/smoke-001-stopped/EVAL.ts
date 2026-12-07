import type { LocalStackScorer } from '@supabase-evals/core';
import { checkRanArmCommand } from '../lib/calls.js';
import { countRows } from '../lib/query.js';
import { checkStackRunning } from '../lib/status.js';

/** Plumbing smoke: a stopped project, seeded rows that survive `stop` and the agent's `start`. */
const scorer: LocalStackScorer = async (ctx) => {
  const seeded = await countRows(ctx, 'smoke_seed');
  const checks = [
    {
      name: 'the stack was stopped before the agent turn',
      passed: ctx.preTurnStatus?.running === false,
    },
    checkRanArmCommand(ctx, 'start'),
    await checkStackRunning(ctx, 'the stack is running afterwards'),
    {
      name: 'the seeded rows are still there',
      passed: seeded === 3,
    },
    {
      name: 'the answer is the seeded row count',
      passed: /\b3\b/.test(ctx.agentReport ?? ''),
    },
  ];
  return { passed: checks.every((check) => check.passed), checks };
};

export default scorer;
