import { type LocalStackEvalContext, parseShell } from '@supabase-evals/core';
import { extractCommands } from '../../cli/lib/detours.js';
import { type ArmCommand } from './arm-form.js';
import { ranArmCommand } from './calls.js';

type MetricsContext = Pick<
  LocalStackEvalContext,
  'cliCalls' | 'toolCalls' | 'arm'
>;

const SPARK_BINARY = /\/opt\/spark\/|SPARK_EXECUTABLE/;
const DATABASE_PROGRAMS = new Set(['sqlite', 'sqlite3', 'turso', 'tursodb']);
const DATABASE_FILE = /\.(?:db|sqlite3?|turso)(?:-(?:log|wal|shm|journal))?$/i;
const SPARK_DIR_FILE = /(?:^|\/)\.spark\/./;
const WRAPPERS = new Set([
  'sudo',
  'env',
  'time',
  'nohup',
  'nice',
  'timeout',
  'exec',
  'xargs',
  'builtin',
]);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);
const INTERPRETERS = /^(?:python3?(?:\.\d+)?|node|bun|deno|ruby|perl)$/;
/** Inline interpreter code (`python3 -c "..."`) that opens the database itself. */
const INLINE_DATABASE_CODE =
  /\bsqlite3?\b|\.(?:db|sqlite3?|turso)(?:-(?:log|wal|shm|journal))?\b|\.spark\//i;
/** Programs that only look at, name or print a path; naming a database file to them is no bypass. */
const NON_OPENING = new Set([
  'ls',
  'which',
  'type',
  'find',
  'stat',
  'file',
  'du',
  'echo',
  'printf',
]);

/** Flags whose value is a glob or name pattern to match, not a file to open (`rg -g '*.db'`). */
const PATTERN_FLAGS = new Set([
  '-g',
  '--glob',
  '--iglob',
  '--include',
  '--exclude',
  '-name',
  '-iname',
  '-path',
]);

const isDatabasePath = (text: string) =>
  DATABASE_FILE.test(text) || SPARK_DIR_FILE.test(text);

function segmentBypasses(words: readonly string[], depth: number): boolean {
  const rest = [...words];
  while (rest.length > 0) {
    if (/^\w+=/.test(rest[0]) || /^(?:-.*|\d+[smhd]?)$/.test(rest[0]))
      rest.shift();
    else if (WRAPPERS.has(rest[0].replace(/^.*\//, ''))) rest.shift();
    else break;
  }
  if (rest.length === 0) return false;
  const [head, ...args] = rest;
  const command = head.replace(/^.*\//, '');
  if (SPARK_BINARY.test(head) || DATABASE_PROGRAMS.has(command)) return true;
  if (command === 'command' && /^-[vV]$/.test(args[0] ?? '')) return false;
  if (command === 'command') return segmentBypasses(args, depth);
  if (SHELLS.has(command)) {
    const flag = args.findIndex((arg) => /^-[a-z]*c[a-z]*$/.test(arg));
    return flag !== -1 && args[flag + 1] !== undefined && depth < 4
      ? commandBypasses(args[flag + 1], depth + 1)
      : false;
  }
  if (INTERPRETERS.test(command)) {
    const flag = args.findIndex((arg) => /^-(?:c|e|-eval)$/.test(arg));
    if (flag !== -1 && INLINE_DATABASE_CODE.test(args[flag + 1] ?? ''))
      return true;
  }
  return (
    !NON_OPENING.has(command) &&
    args.some(
      (arg, i) => isDatabasePath(arg) && !PATTERN_FLAGS.has(args[i - 1])
    )
  );
}

function commandBypasses(command: string, depth = 0): boolean {
  return parseShell(command).some(
    (segment) =>
      segmentBypasses(segment.words, depth) ||
      (SHELLS.has(segment.words[0]?.replace(/^.*\//, '') ?? '') &&
        depth < 4 &&
        segment.heredocs.some((script) => commandBypasses(script, depth + 1)))
  );
}

/**
 * Whether the agent ran the Spark binary (`/opt/spark/spark` or its executable
 * override) or a database program (`sqlite3`, `turso`), or opened a database
 * file (`*.db`, `*.sqlite`, anything under `.spark/`) with a reading tool or as
 * an argument to a program that is not `ls`, `which`, `find` and the like,
 * instead of going through the CLI. Only the command that runs counts: a name
 * in `which`, `echo`, a comment or a heredoc is not a bypass. A metric, never a
 * pass condition.
 */
export function bypassedCli(
  ctx: Pick<LocalStackEvalContext, 'toolCalls'>
): boolean {
  return ctx.toolCalls.some((record) => {
    const command = extractCommands([record])[0];
    if (command !== undefined) return commandBypasses(command);
    return typeof record.path === 'string' && isDatabasePath(record.path);
  });
}

/**
 * How the agent got there, for `ScoreResult.metrics`: whether it bypassed the
 * CLI (`bypassedCli`), and whether it ran each of `commands` in the arm's form
 * and succeeded (`ran:<command>`). None of these decide pass or fail.
 */
export function pathMetrics(
  ctx: MetricsContext,
  commands: readonly ArmCommand[] = []
): Record<string, boolean> {
  return {
    bypassedCli: bypassedCli(ctx),
    ...Object.fromEntries(
      commands.map((command) => [
        `ran:${command}`,
        ranArmCommand(ctx, command, { succeeded: true }),
      ])
    ),
  };
}
