import type { LocalStackScorer } from '@supabase-evals/core';
import {
  checkHarnessCallsInArmForm,
  checkRanArmCommand,
} from '../lib/calls.js';
import { sparkQuery } from '../lib/query.js';
import { armStatus } from '../lib/status.js';

/** Plumbing smoke: the arm's lifecycle starts the stack, the agent's `db query` runs, calls are logged by caller. */
const scorer: LocalStackScorer = async (ctx) => {
  const status = await armStatus(ctx);
  const rows = await sparkQuery(ctx, 'select 1 as one').catch(() => undefined);
  const checks = [
    {
      name: 'the harness started the stack before the agent turn',
      passed: ctx.preTurnStatus?.running === true && status.running,
    },
    checkRanArmCommand(ctx, 'db query'),
    checkHarnessCallsInArmForm(ctx),
    {
      name: 'the arm answers select 1',
      passed: rows?.rows.length === 1 && Number(rows.rows[0].one) === 1,
    },
  ];
  return { passed: checks.every((check) => check.passed), checks };
};

export default scorer;
