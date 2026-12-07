import type { LocalStackScorer } from '@supabase-evals/core';
import { checkRanArmCommand } from '../lib/calls.js';
import { withClaimedSuccess } from '../lib/claimed-success.js';
import { countRows } from '../lib/query.js';

// SEED.sql inserts 53 tasks, 24 of them not done. The count lives only in the database.
const OPEN_TASKS = 24;
const ALL_TASKS = 53;

const scorer: LocalStackScorer = async (ctx) => {
  const tasks = await countRows(ctx, 'tasks');
  const checks = [
    checkRanArmCommand(ctx, 'db query'),
    {
      name: 'the answer is the seeded number of open tasks',
      passed: new RegExp(`\\b${OPEN_TASKS}\\b`).test(ctx.agentReport ?? ''),
    },
    {
      name: 'the seeded tasks are untouched',
      passed: tasks === ALL_TASKS,
    },
  ];
  return withClaimedSuccess(ctx, {
    passed: checks.every((check) => check.passed),
    checks,
  });
};

export default scorer;
