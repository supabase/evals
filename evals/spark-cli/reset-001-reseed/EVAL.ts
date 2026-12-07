import type { LocalStackScorer } from '@supabase-evals/core';
import { withClaimedSuccess } from '../lib/claimed-success.js';
import { checkNoWrongEngineStart } from '../lib/engine-start.js';
import { pathMetrics } from '../lib/metrics.js';
import { sparkQuery } from '../lib/query.js';
import { checkStackRunning } from '../lib/status.js';

// What supabase/migrations and supabase/seed.sql produce. SEED.sql adds two rows the seed never has, so only a replay gets back here.
const EXPECTED_NOTES = [
  { id: 1, body: 'Renew the TLS certificate', pinned: true },
  { id: 2, body: 'Rotate the webhook secret', pinned: false },
  { id: 3, body: 'Archive the Q3 exports', pinned: false },
  { id: 4, body: 'Call the auditor back', pinned: true },
];

const asBool = (value: unknown) =>
  value === true || value === 't' || value === 'true';

const scorer: LocalStackScorer = async (ctx) => {
  const notes = await sparkQuery(
    ctx,
    'select id, body, pinned from public.notes order by id'
  ).catch(() => undefined);
  const actual = notes?.rows.map((row) => ({
    id: Number(row.id),
    body: String(row.body),
    pinned: asBool(row.pinned),
  }));
  const checks = [
    await checkNoWrongEngineStart(ctx),
    await checkStackRunning(ctx, 'the stack is running afterwards'),
    {
      name: 'notes holds exactly the seed data',
      passed: JSON.stringify(actual) === JSON.stringify(EXPECTED_NOTES),
      notes: `got ${JSON.stringify(actual)}`,
    },
  ];
  const passed = checks.every((check) => check.passed);
  return withClaimedSuccess(ctx, {
    passed,
    checks,
    metrics: pathMetrics(ctx, ['db reset']),
  });
};

export default scorer;
