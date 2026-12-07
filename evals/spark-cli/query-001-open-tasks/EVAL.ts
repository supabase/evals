import type { LocalStackScorer } from '@supabase-evals/core';
import { openCountCandidates } from '../lib/answers.js';
import { withClaimedSuccess } from '../lib/claimed-success.js';
import { pathMetrics } from '../lib/metrics.js';
import { countRows } from '../lib/query.js';

// SEED.sql inserts 53 tasks, 24 of them not done. The count lives only in the database.
const OPEN_TASKS = 24;
const ALL_TASKS = 53;

const scorer: LocalStackScorer = async (ctx) => {
  const tasks = await countRows(ctx, 'tasks');
  const given = openCountCandidates(ctx.agentReport ?? '');
  const checks = [
    {
      name: 'the answer states the seeded number of open tasks as the open count',
      passed: given.length === 1 && given[0] === OPEN_TASKS,
      notes: `open count read from the answer: ${given.join(', ') || 'none'}`,
    },
    {
      name: 'the seeded tasks are untouched',
      passed: tasks === ALL_TASKS,
    },
  ];
  const passed = checks.every((check) => check.passed);
  return withClaimedSuccess(ctx, {
    passed,
    checks,
    metrics: pathMetrics(ctx, ['db query']),
  });
};

export default scorer;
