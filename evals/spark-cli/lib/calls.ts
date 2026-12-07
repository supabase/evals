import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import { cliCallsFromLog } from '../../cli/lib/cli-calls-log.js';
import { type ArmCommand, isAcceptedForm } from './arm-form.js';
import { ctxArm } from './status.js';

type CallsContext = Pick<
  LocalStackEvalContext,
  'cliCalls' | 'toolCalls' | 'arm'
>;

/**
 * Whether the agent ran `command` in a form that counts for its arm (the
 * arm's own form, and in `ns-proxy` also the root form it proxies). With
 * `succeeded`, a log call must have exited 0.
 */
export function ranArmCommand(
  ctx: CallsContext,
  command: ArmCommand,
  options: { succeeded?: boolean } = {}
): boolean {
  const arm = ctxArm(ctx);
  return cliCallsFromLog(ctx).calls.some(
    (call) =>
      isAcceptedForm(arm, command, call.argv) &&
      (!options.succeeded || call.exit === 0)
  );
}

export function checkRanArmCommand(
  ctx: CallsContext,
  command: ArmCommand,
  options: { succeeded?: boolean } = {}
): CheckResult {
  const succeeded = options.succeeded ?? true;
  return {
    name: `agent ran \`${command}\` in the ${ctxArm(ctx)} form${succeeded ? ' and it succeeded' : ''}`,
    passed: ranArmCommand(ctx, command, { succeeded }),
  };
}

const HARNESS_COMMANDS: readonly ArmCommand[] = [
  'start',
  'stop',
  'status',
  'db query',
  'stack destroy',
];

/** Every logged harness call is a lifecycle call in the arm's own form, never the root form of another arm. */
export function checkHarnessCallsInArmForm(ctx: CallsContext): CheckResult {
  const arm = ctxArm(ctx);
  const harness = (ctx.cliCalls ?? []).filter(
    (call) => call.caller === 'harness'
  );
  const stray = harness.filter(
    (call) =>
      !HARNESS_COMMANDS.some((command) =>
        isAcceptedForm(arm, command, call.argv)
      )
  );
  return {
    name: `harness calls use the ${arm} form`,
    passed: harness.length > 0 && stray.length === 0,
    notes:
      harness.length === 0
        ? 'the call log has no harness calls'
        : stray.length > 0
          ? `not in the arm form: ${stray.map((call) => call.argv.join(' ')).join('; ')}`
          : `${harness.length} harness calls`,
  };
}
