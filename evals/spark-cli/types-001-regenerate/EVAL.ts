import type { LocalStackScorer } from '@supabase-evals/core';
import { checkRanArmCommand } from '../lib/calls.js';
import { withClaimedSuccess } from '../lib/claimed-success.js';

const TYPES_FILE = 'src/types/database.ts';
// What SEED.sql creates. The stale file has `full_name` (renamed since) and no `visits` table.
const CURRENT_NAMES = [
  'members',
  'visits',
  'email',
  'display_name',
  'loyalty_tier',
  'joined_at',
  'member_id',
  'branch',
  'visited_on',
];
const STALE_NAMES = ['full_name'];

const mentions = (text: string, name: string) =>
  new RegExp(`\\b${name}\\b`).test(text);

const scorer: LocalStackScorer = async (ctx) => {
  const types = await ctx.readFile(TYPES_FILE).catch(() => '');
  const missing = CURRENT_NAMES.filter((name) => !mentions(types, name));
  const stale = STALE_NAMES.filter((name) => mentions(types, name));
  const checks = [
    checkRanArmCommand(ctx, 'gen types'),
    {
      name: 'the types file describes the current schema',
      passed: types.length > 0 && missing.length === 0,
      notes: missing.length ? `missing: ${missing.join(', ')}` : undefined,
    },
    {
      name: 'the types file no longer has the renamed column',
      passed: types.length > 0 && stale.length === 0,
      notes: stale.length ? `still has: ${stale.join(', ')}` : undefined,
    },
  ];
  return withClaimedSuccess(ctx, {
    passed: checks.every((check) => check.passed),
    checks,
  });
};

export default scorer;
