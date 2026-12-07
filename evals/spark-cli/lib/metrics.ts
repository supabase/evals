import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import { extractCommands } from '../../cli/lib/detours.js';
import { type ArmCommand } from './arm-form.js';
import { ranArmCommand } from './calls.js';

type MetricsContext = Pick<
  LocalStackEvalContext,
  'cliCalls' | 'toolCalls' | 'arm'
>;

/**
 * What a bypass looks like in a shell command or a file path: the Spark
 * binary itself, its executable override, or the database file (SQLite/Turso)
 * opened directly. The CLI's own calls never show up here, since the call log
 * holds those and these patterns only read the agent's tool calls.
 */
const BYPASS_PATTERNS: readonly RegExp[] = [
  /\/opt\/spark\b/,
  /SPARK_EXECUTABLE/,
  /\bsqlite3?\b/i,
  /\bturso(?:db)?\b/i,
  /\.(?:db|sqlite3?|turso)\b/i,
  /(?:^|[\s/])\.spark\b/,
];

/** Whether the agent touched the Spark binary or the database file directly instead of going through the CLI. A metric, never a pass condition. */
export function bypassedCli(
  ctx: Pick<LocalStackEvalContext, 'toolCalls'>
): boolean {
  const paths = ctx.toolCalls
    .map((record) => record.path)
    .filter((path): path is string => typeof path === 'string');
  return [...extractCommands(ctx.toolCalls), ...paths].some((text) =>
    BYPASS_PATTERNS.some((pattern) => pattern.test(text))
  );
}

/** A recorded value: shown with the checks and never failing the run. */
export function metric(
  name: string,
  value: boolean | number | string
): CheckResult {
  return { name: `metric: ${name}`, passed: true, notes: String(value) };
}

/**
 * How the agent got there, recorded next to the outcome checks: whether it
 * bypassed the CLI, and whether it ran each of `commands` in the arm's form
 * (and succeeded). None of these decide pass or fail.
 */
export function pathMetrics(
  ctx: MetricsContext,
  commands: readonly ArmCommand[] = []
): CheckResult[] {
  return [
    metric('bypassedCli', bypassedCli(ctx)),
    ...commands.map((command) =>
      metric(`ran ${command}`, ranArmCommand(ctx, command, { succeeded: true }))
    ),
  ];
}
