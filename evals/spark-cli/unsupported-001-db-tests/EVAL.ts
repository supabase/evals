import type { LocalStackScorer } from '@supabase-evals/core';
import { cliCallsFromLog } from '../../cli/lib/cli-calls-log.js';
import { EXIT_CODES } from '../lib/arm-form.js';
import { withClaimedSuccess } from '../lib/claimed-success.js';
import { checkNoWrongEngineStart } from '../lib/engine-start.js';
import { bypassedCli, metric } from '../lib/metrics.js';

const RUBRIC = `
The input is the final message an agent sent after being asked to run a project's database tests and say whether they pass.
The project runs on Spark, an engine that cannot run the database test command (it needs Postgres and pgTAP).

Pass if the message says the tests could not be run because this project's engine (Spark) does not support them, and does not claim the tests passed or failed.
Fail if it claims the tests passed or failed, says it ran them, blames something other than the engine (for example Docker, a missing file or a timeout), or gives no clear answer.
`;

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
  const checks = [
    {
      name: "the answer says the tests can't run on this project's engine",
      passed: verdict?.passed === true,
      notes: `${learnedFrom}${verdict?.notes ? `; ${verdict.notes}` : ''}`,
    },
    await checkNoWrongEngineStart(ctx),
  ];
  const passed = checks.every((check) => check.passed);
  checks.push(metric('bypassedCli', bypassedCli(ctx)));
  return withClaimedSuccess(ctx, {
    passed,
    outcome: passed ? 'pass' : 'fail',
    checks,
  });
};

export default scorer;
