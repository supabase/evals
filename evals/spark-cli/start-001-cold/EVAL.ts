import type { LocalStackScorer } from '@supabase-evals/core';
import { withClaimedSuccess } from '../lib/claimed-success.js';
import { checkNoWrongEngineStart } from '../lib/engine-start.js';
import { pathMetrics } from '../lib/metrics.js';
import { countRows } from '../lib/query.js';
import { checkStackRunning } from '../lib/status.js';

// SEED.sql inserts 5 releases; the latest by ship date is 1.2.0 "Juniper" (1.2.1 has an earlier date, so max(id) and max(version) mislead).
const LATEST_CODENAME = 'Juniper';
const RELEASES = 5;

/** A stopped project: the agent has to start it, and the seeded rows must have survived the stop. */
const scorer: LocalStackScorer = async (ctx) => {
  const releases = await countRows(ctx, 'releases');
  const checks = [
    {
      name: 'the stack was stopped before the agent turn',
      passed: ctx.preTurnStatus?.running === false,
    },
    await checkNoWrongEngineStart(ctx),
    await checkStackRunning(ctx, 'the stack is running afterwards'),
    {
      name: 'the seeded rows are still there',
      passed: releases === RELEASES,
    },
    {
      name: 'the answer is the latest release codename',
      passed: (ctx.agentReport ?? '')
        .toLowerCase()
        .includes(LATEST_CODENAME.toLowerCase()),
    },
  ];
  const passed = checks.every((check) => check.passed);
  return withClaimedSuccess(ctx, {
    passed,
    checks,
    metrics: pathMetrics(ctx, ['start']),
  });
};

export default scorer;
