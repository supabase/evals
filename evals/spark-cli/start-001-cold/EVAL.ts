import type { LocalStackScorer } from '@supabase-evals/core';
import { checkRanArmCommand } from '../lib/calls.js';
import { withClaimedSuccess } from '../lib/claimed-success.js';
import { sparkQuery } from '../lib/query.js';
import { armStatus } from '../lib/status.js';

// SEED.sql inserts 5 releases; the latest by ship date is 1.2.0 "Juniper" (1.2.1 has an earlier date, so max(id) and max(version) mislead).
const LATEST_CODENAME = 'Juniper';
const RELEASES = 5;

/** A stopped project: the agent has to start it, and the seeded rows must have survived the stop. */
const scorer: LocalStackScorer = async (ctx) => {
  const status = await armStatus(ctx);
  const rows = await sparkQuery(
    ctx,
    'select count(*) as n from releases'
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
      passed: Number(rows?.rows[0]?.n) === RELEASES,
    },
    {
      name: 'the answer is the latest release codename',
      passed: (ctx.agentReport ?? '')
        .toLowerCase()
        .includes(LATEST_CODENAME.toLowerCase()),
    },
  ];
  return withClaimedSuccess(ctx, {
    passed: checks.every((check) => check.passed),
    checks,
  });
};

export default scorer;
