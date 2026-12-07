import {
  CLI_CALLS_LOG_PATH,
  SQLSTATE_RE,
  STDERR_TAIL_BYTES,
} from '@supabase-evals/core';
import type { DockerSandbox } from './docker-sandbox.js';

/** Root-owned script the logging wrapper hands each finished call to. */
export const CALL_LOGGER_PATH = '/usr/local/lib/supabase-evals-log-call.mjs';

/** Env var set on every harness-side command, so its CLI calls log as `caller: harness`. */
export const HARNESS_CALL_ENV = 'EVALS_HARNESS_CALL';

/**
 * The Node script that appends one `CliCallEntry` to the call log. Args:
 * armId, exit code, start time, stderr file, then the caller's argv.
 */
export function buildCallLoggerScript(): string {
  return `import { appendFileSync, closeSync, fstatSync, openSync, readSync } from 'node:fs';
const [armId, rc, ts, errPath, ...argv] = process.argv.slice(2);
let stderrTail = '';
try {
  const fd = openSync(errPath, 'r');
  const size = fstatSync(fd).size;
  const length = Math.min(size, ${STDERR_TAIL_BYTES});
  const buffer = Buffer.alloc(length);
  readSync(fd, buffer, 0, length, size - length);
  closeSync(fd);
  stderrTail = buffer.toString('utf8');
} catch {}
const env = {};
for (const [name, value] of Object.entries(process.env)) {
  if (!name.startsWith('SUPABASE_') || value === undefined) continue;
  env[name] = /TOKEN|PASSWORD|SECRET|KEY/.test(name) ? '<redacted>' : value;
}
for (const flag of ['--workdir', '--profile']) {
  argv.forEach((arg, i) => {
    if (arg === flag && argv[i + 1] !== undefined) env[flag] = argv[i + 1];
    else if (arg.startsWith(flag + '=')) env[flag] = arg.slice(flag.length + 1);
  });
}
const sqlstate = new RegExp(${JSON.stringify(SQLSTATE_RE.source)}).exec(stderrTail)?.[1];
const entry = {
  argv,
  exit: Number(rc),
  ts,
  caller: process.env.${HARNESS_CALL_ENV} === '1' ? 'harness' : 'agent',
  cwd: process.cwd(),
  armId,
  env,
  stderrTail,
  ...(sqlstate ? { sqlstate } : {}),
};
appendFileSync(${JSON.stringify(CLI_CALLS_LOG_PATH)}, JSON.stringify(entry) + '\\n');
`;
}

/**
 * Turns a `supabase` wrapper or shim into its logging form: the real CLI runs
 * as a child (not `exec`), its stderr still reaches the caller, and the call
 * is logged with the argv the caller typed, before any rewrite. Harness calls
 * skip the rewrites, which exist only for the agent's own commands.
 */
export function withCallLogging(
  script: string,
  logging: { armId: string; nodeBin: string }
): string {
  const lines = script.split('\n');
  const realAt = lines.findIndex((line) => line.startsWith('REAL='));
  if (realAt === -1) throw new Error('wrapper script has no REAL= line');
  const run = [
    '__evals_run() {',
    '  local ts err rc',
    '  ts="$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)"',
    '  err="$(mktemp)"',
    // stderr goes through tee (kept for the tail and still shown to the
    // caller); stdout and stdin are untouched.
    '  { "$REAL" "$@" 2>&1 1>&3 3>&- | tee "$err" >&2 3>&-; rc=${PIPESTATUS[0]}; } 3>&1',
    `  ${shellQuote(logging.nodeBin)} ${CALL_LOGGER_PATH} ${shellQuote(logging.armId)} "$rc" "$ts" "$err" "\${__EVALS_ARGV[@]}" 2>/dev/null || true`,
    '  rm -f "$err"',
    '  exit "$rc"',
    '}',
    '__EVALS_ARGV=("$@")',
    `if [ "$${HARNESS_CALL_ENV}" = 1 ]; then __evals_run "$@"; fi`,
  ];
  const body = lines
    .slice(realAt + 1)
    .map((line) => line.replaceAll('exec "$REAL"', '__evals_run'));
  return [...lines.slice(0, realAt + 1), ...run, ...body].join('\n');
}

/**
 * Writes the logger script and an empty, agent-writable call log. Returns the
 * absolute `node` path the wrapper calls the logger with.
 */
export async function installCallLogger(
  sandbox: DockerSandbox
): Promise<string> {
  const node = (await sandbox.runShellAsRoot('command -v node')).stdout.trim();
  if (!node) throw new Error('node is not installed in the sandbox image');
  await sandbox.writeRootFile(CALL_LOGGER_PATH, buildCallLoggerScript());
  const log = await sandbox.runShell(`: > ${CLI_CALLS_LOG_PATH}`);
  if (!log.ok) {
    throw new Error(`failed to create ${CLI_CALLS_LOG_PATH}: ${log.stderr}`);
  }
  return node;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}
