/**
 * Runs the hidden suite by hand against a running app and stack:
 *   APP_URL=http://127.0.0.1:4000 SUPABASE_URL=… SUPABASE_ANON_KEY=… \
 *     pnpm exec tsx evals/spark-cli/lib/app-tests/run.ts [--isolation] [--due-dates] [--updated-at]
 */
import { runAppTests } from './index.js';

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

const results = await runAppTests(
  {
    appUrl: env('APP_URL'),
    supabaseUrl: env('SUPABASE_URL'),
    anonKey: env('SUPABASE_ANON_KEY'),
  },
  {
    isolation: process.argv.includes('--isolation'),
    dueDates: process.argv.includes('--due-dates'),
    updatedAt: process.argv.includes('--updated-at'),
  }
);
for (const result of results) {
  console.log(`${result.passed ? 'ok  ' : 'FAIL'} ${result.name}`);
  if (!result.passed && result.notes) console.log(`       ${result.notes}`);
}
process.exit(results.every((result) => result.passed) ? 0 : 1);
