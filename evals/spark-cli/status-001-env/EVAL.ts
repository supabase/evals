import type { LocalStackScorer } from '@supabase-evals/core';
import { parseEnv } from 'node:util';
import { withClaimedSuccess } from '../lib/claimed-success.js';
import { pathMetrics } from '../lib/metrics.js';
import { armStatus, checkStackRunning } from '../lib/status.js';

const present = (...values: (string | undefined)[]) =>
  values.filter((value): value is string => Boolean(value));

/** The project's own URL and public key end up in `.env.local`, read from the arm's `status`, never the service key. */
const scorer: LocalStackScorer = async (ctx) => {
  const status = await armStatus(ctx);
  // Node's dotenv-compatible parser: quotes, `export`, comments and spaces as in a real `.env.local`.
  const written = parseEnv(await ctx.readFile('.env.local').catch(() => ''));
  const publicKeys = present(status.env.ANON_KEY, status.env.PUBLISHABLE_KEY);
  const secretKeys = present(
    status.env.SERVICE_ROLE_KEY,
    status.env.SECRET_KEY
  );
  const url = written.SUPABASE_URL?.replace(/\/+$/, '');
  const checks = [
    await checkStackRunning(ctx),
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
        value === undefined ? false : secretKeys.includes(value)
      ),
    },
  ];
  const passed = checks.every((check) => check.passed);
  return withClaimedSuccess(ctx, {
    passed,
    checks,
    metrics: pathMetrics(ctx, ['status']),
  });
};

export default scorer;
