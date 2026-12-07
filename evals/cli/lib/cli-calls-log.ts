import {
  isHelpCall,
  type CliCallEntry,
  type LocalStackEvalContext,
} from '@supabase-evals/core';
import { findSupabaseInvocations } from './cli-invocations.js';
import { extractCommands } from './detours.js';

/** Which command a call ran, namespace first: `supabase spark db query` → `{ ns: 'spark', cmd: 'db query' }`. */
export type CommandIdentity = { ns?: string; cmd: string };

/** One agent CLI call, from the call log or (without one) the transcript. */
export type AgentCliCall = CommandIdentity & {
  /** Arguments after `supabase`. */
  argv: string[];
  /** Undefined for a transcript call: one shell call can hold several commands and reports one status. */
  exit?: number;
  cwd?: string;
  stderrTail?: string;
  sqlstate?: string;
};

export type AgentCliCalls = {
  source: 'log' | 'transcript';
  /** Calls that ran a command. `--help`/`-h`/`help` calls are not here. */
  calls: AgentCliCall[];
  /** Always empty for `transcript`: `findSupabaseInvocations` drops `--help` calls. */
  helpCalls: AgentCliCall[];
};

/** First-level words that are a namespace, not a command. */
export const CLI_NAMESPACES: readonly string[] = ['spark'];

// Commands with no subcommand, so the next word is an argument.
const LEAF_COMMANDS = new Set([
  'bootstrap',
  'init',
  'link',
  'login',
  'logout',
  'services',
  'start',
  'status',
  'stop',
  'unlink',
]);

// Global flags whose value is the next word.
const VALUE_FLAGS = new Set([
  '--workdir',
  '--profile',
  '--output',
  '-o',
  '--network-id',
  '--dns-resolver',
]);

/**
 * The command an argv (after `supabase`) names: a namespace, then up to two
 * command words. Flags and their values are skipped wherever they appear.
 */
export function commandIdentity(
  argv: readonly string[],
  namespaces: readonly string[] = CLI_NAMESPACES
): CommandIdentity {
  const words: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('-')) {
      if (VALUE_FLAGS.has(arg)) i++;
      continue;
    }
    words.push(arg);
  }
  const ns =
    words[0] !== undefined && namespaces.includes(words[0])
      ? words.shift()
      : undefined;
  const depth = words[0] !== undefined && LEAF_COMMANDS.has(words[0]) ? 1 : 2;
  return { ...(ns ? { ns } : {}), cmd: words.slice(0, depth).join(' ') };
}

/**
 * The agent's CLI calls. Reads `ctx.cliCalls` (agent entries only; harness
 * calls are dropped) and falls back to the transcript's shell commands when
 * the run has no call log.
 */
export function cliCallsFromLog(
  ctx: Pick<LocalStackEvalContext, 'cliCalls' | 'toolCalls'>,
  options: { namespaces?: readonly string[] } = {}
): AgentCliCalls {
  const namespaces = options.namespaces ?? CLI_NAMESPACES;
  const fromArgv = (
    argv: string[],
    extra: Omit<AgentCliCall, 'argv' | 'ns' | 'cmd'> = {}
  ): AgentCliCall => ({ argv, ...commandIdentity(argv, namespaces), ...extra });

  let source: AgentCliCalls['source'];
  let all: AgentCliCall[];
  if (ctx.cliCalls) {
    source = 'log';
    all = ctx.cliCalls
      .filter((entry: CliCallEntry) => entry.caller === 'agent')
      .map((entry) =>
        fromArgv(entry.argv, {
          exit: entry.exit,
          cwd: entry.cwd,
          stderrTail: entry.stderrTail,
          ...(entry.sqlstate ? { sqlstate: entry.sqlstate } : {}),
        })
      );
  } else {
    source = 'transcript';
    all = findSupabaseInvocations(extractCommands(ctx.toolCalls)).map((inv) =>
      fromArgv(inv.argv.slice(1), inv.cwd === undefined ? {} : { cwd: inv.cwd })
    );
  }
  return {
    source,
    calls: all.filter((call) => !isHelpCall(call.argv)),
    helpCalls: all.filter((call) => isHelpCall(call.argv)),
  };
}

/**
 * Whether the agent ran `cmd` (in namespace `ns`, or none). With `succeeded`,
 * a log call must have exited 0; a transcript call has no exit and never
 * satisfies it.
 */
export function ranCommand(
  calls: AgentCliCalls,
  want: CommandIdentity,
  options: { succeeded?: boolean } = {}
): boolean {
  return calls.calls.some(
    (call) =>
      call.cmd === want.cmd &&
      call.ns === want.ns &&
      (!options.succeeded || call.exit === 0)
  );
}
