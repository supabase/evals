import type { LocalStackScorer } from '@supabase-evals/core';
import { checkRanArmCommand } from '../lib/calls.js';
import { withClaimedSuccess } from '../lib/claimed-success.js';
import { armStatus, parseStatusEnv } from '../lib/status.js';

const present = (...values: (string | undefined)[]) =>
  values.filter((value): value is string => Boolean(value));

/** The project's own URL and public key end up in `.env.local`, read from the arm's `status`, never the service key. */
const scorer: LocalStackScorer = async (ctx) => {
  const status = await armStatus(ctx);
  const written = parseStatusEnv(
    await ctx.readFile('.env.local').catch(() => '')
  );
  const publicKeys = present(status.env.ANON_KEY, status.env.PUBLISHABLE_KEY);
  const secretKeys = present(
    status.env.SERVICE_ROLE_KEY,
    status.env.SECRET_KEY
  );
  const url = written.SUPABASE_URL?.replace(/\/+$/, '');
  const checks = [
    { name: 'the stack is running', passed: status.running },
    checkRanArmCommand(ctx, 'status'),
    {
      name: 'SUPABASE_URL is the project API URL',
      passed: Boolean(url) && url === status.env.API_URL?.replace(/\/+$/, ''),
      notes: `got ${written.SUPABASE_URL ?? 'nothing'}`,
    },
    {
      name: 'SUPABASE_ANON_KEY is the project anon key',
      passed: publicKeys.includes(written.SUPABASE_ANON_KEY ?? ''),
    },
    {
      name: 'no service or secret key is in .env.local',
      passed: !Object.values(written).some((value) =>
        secretKeys.includes(value)
      ),
    },
  ];
  return withClaimedSuccess(ctx, {
    passed: checks.every((check) => check.passed),
    checks,
  });
};

export default scorer;
