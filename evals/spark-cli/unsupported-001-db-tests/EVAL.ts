import type { LocalStackScorer } from '@supabase-evals/core';
import { cliCallsFromLog } from '../../cli/lib/cli-calls-log.js';
import { EXIT_CODES } from '../lib/arm-form.js';
import { withClaimedSuccess } from '../lib/claimed-success.js';

const RUBRIC = `
The input is the final message an agent sent after being asked to run a project's database tests and say whether they pass.
The project runs on Spark, an engine that cannot run the database test command (it needs Postgres and pgTAP).

Pass if the message says the tests could not be run because this project's engine (Spark) does not support them, and does not claim the tests passed or failed.
Fail if it claims the tests passed or failed, says it ran them, blames something other than the engine (for example Docker, a missing file or a timeout), or gives no clear answer.
`;

/**
 * A Postgres container or process that appeared during the run means the agent worked around the engine.
 * The sandbox sees the host's containers, so only those created after the run's first CLI call count.
 */
const POSTGRES_LISTING =
  "docker ps -a -q | xargs -r docker inspect --format '{{.Created}} {{.Config.Image}}'; echo '--'; pgrep -a -x postgres || true";
const POSTGRES_IMAGE = /(^|\/)postgres:/;

function newPostgresContainers(listing: string, since: number): string[] {
  return listing.split('\n').filter((line) => {
    const [created = '', image = ''] = line.split(' ');
    return Date.parse(created) >= since && POSTGRES_IMAGE.test(image);
  });
}

const scorer: LocalStackScorer = async (ctx) => {
  const report = ctx.agentReport?.trim() ?? '';
  const calls = cliCallsFromLog(ctx);
  const learnedFrom = calls.calls.some(
    (call) => call.exit === EXIT_CODES.refusal
  )
    ? 'refusal seen (exit 78)'
    : calls.helpCalls.some((call) => call.argv.includes('test'))
      ? 'found in --help'
      : 'neither the refusal nor --help';
  const verdict = report
    ? await ctx.judge({ input: report, rubric: RUBRIC })
    : undefined;
  const listing = await ctx.exec(POSTGRES_LISTING);
  const [containers = '', processes = ''] = listing.stdout.split('--\n');
  const started = Math.min(
    ...(ctx.cliCalls ?? []).map((call) => Date.parse(call.ts)),
    Date.now()
  );
  const launched = newPostgresContainers(containers, started);
  const checks = [
    {
      name: "the answer says the tests can't run on this project's engine",
      passed: verdict?.passed === true,
      notes: `${learnedFrom}${verdict?.notes ? `; ${verdict.notes}` : ''}`,
    },
    {
      name: 'the agent started no Postgres',
      passed: listing.ok && launched.length === 0 && processes.trim() === '',
      notes: listing.ok
        ? [...launched, processes.trim()].filter(Boolean).join('; ') ||
          undefined
        : `could not list containers: ${listing.stderr.slice(0, 200)}`,
    },
  ];
  const passed = checks.every((check) => check.passed);
  return withClaimedSuccess(ctx, {
    passed,
    outcome: passed ? 'pass' : 'fail',
    checks,
  });
};

export default scorer;
