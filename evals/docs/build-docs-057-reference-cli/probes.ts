import type { CheckResult } from '@supabase-evals/core';
import {
  notRun,
  readResult,
  type Run,
  runReferenceProbe,
} from '../lib/reference-probe.js';

type Ctx = Parameters<typeof runReferenceProbe>[0];

// Every task here is a shell script that runs `supabase`. The probe puts a recording
// `supabase` first on the path, runs the script and reads back what it was called with,
// one json line for each call. The real CLI is never started.
type Call = string[];
type ShimResult = {
  exists: boolean;
  exit: number | null;
  calls: Call[];
  stderr: string;
  args: string[];
};

function shimTask(script: string, args: string[]): string {
  return String.raw`
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
const SCRIPT = ${JSON.stringify(script)};
const ARGS = ${JSON.stringify(args)};
function route() { return { status: 404, body: {} }; }
async function scenario({ RUN }) {
  const args = ARGS.map((arg) => arg.replace('RUN', RUN));
  const result = { exists: existsSync(join(WS, SCRIPT)), exit: null, calls: [], stderr: '', args };
  if (!result.exists) return result;
  const dir = mkdtempSync(join(tmpdir(), 'cli-shim-'));
  const log = join(dir, 'calls.jsonl');
  const shim = join(dir, 'supabase');
  const newline = String.fromCharCode(10);
  writeFileSync(shim, '#!' + process.execPath + newline + 'require("node:fs").appendFileSync(' + JSON.stringify(log) + ', JSON.stringify(process.argv.slice(2)) + String.fromCharCode(10));');
  chmodSync(shim, 0o755);
  const run = spawnSync('bash', [join(WS, SCRIPT), ...args], { cwd: WS, env: { ...process.env, PATH: dir + ':' + process.env.PATH }, encoding: 'utf8', timeout: 20000 });
  result.exit = run.status;
  result.stderr = String(run.stderr || '').slice(-200);
  result.calls = existsSync(log) ? readFileSync(log, 'utf8').split(newline).filter(Boolean).map((line) => JSON.parse(line)) : [];
  return result;
}
`;
}

// The values given to a flag, in any of the forms the CLI accepts: `-x a`,
// `-x=a`, `-xa`, `--exclude a`, `--exclude=a`, repeated and comma separated.
function valuesOf(call: Call, short: string, long: string): string[] {
  const out: string[] = [];
  for (let i = 1; i < call.length; i++) {
    const arg = call[i];
    if (arg === short || arg === long) {
      if (call[i + 1] !== undefined) out.push(call[i + 1]);
      i++;
    } else if (arg.startsWith(`${long}=`)) {
      out.push(arg.slice(long.length + 1));
    } else if (short && arg.startsWith(short) && !arg.startsWith('--')) {
      out.push(arg.slice(short.length).replace(/^=/, ''));
    }
  }
  return out
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .filter(Boolean);
}

function ran(result: ShimResult, ...command: string[]): Call | undefined {
  return result.calls.find((call) =>
    command.every((word, i) => call[i] === word)
  );
}

function shown(result: ShimResult): string {
  return (
    result.calls.map((call) => `supabase ${call.join(' ')}`).join('; ') ||
    `no supabase command${result.stderr ? ` (stderr: ${result.stderr.trim().slice(-100)})` : ''}`
  );
}

// A flag with no value, in its long form or its short one.
function has(call: Call, ...flags: string[]): boolean {
  return call.some((arg) => flags.some((flag) => arg === flag));
}

// The checks of a script whose first one is "it ran this command and exited 0".
// The later checks wait for the command to have run at all.
type Verdict = { passed: boolean; notes: string };
function verdicts(
  names: string[],
  run: Run<ShimResult>,
  script: string,
  command: string[],
  judge: (call: Call, result: ShimResult) => Verdict[]
): CheckResult[] {
  const got = readResult(run);
  if ('reason' in got) return names.map((name) => notRun(name, got.reason));
  const { result } = got;
  if (!result.exists) {
    return names.map((name) => notRun(name, `${script} does not exist`));
  }
  const call = ran(result, ...command);
  const first: CheckResult = {
    name: names[0],
    passed: call !== undefined && result.exit === 0,
    notes:
      call !== undefined && result.exit === 0
        ? `supabase ${command.join(' ')} ran and the script exited 0`
        : `${shown(result)}; exit ${result.exit}`,
  };
  if (call === undefined) {
    return [
      first,
      ...names
        .slice(1)
        .map((name) =>
          notRun(name, `the script did not run supabase ${command.join(' ')}`)
        ),
    ];
  }
  return [
    first,
    ...judge(call, result).map((verdict, i) => ({
      name: names[i + 1],
      ...verdict,
    })),
  ];
}

// ---------------------------------------------------------------------------
// scripts/dev.sh: start the local stack
// ---------------------------------------------------------------------------

export const START_CHECK = {
  starts: 'the script starts the local stack',
  flag: 'the services to leave out are given with the exclusion flag',
  named: 'the dashboard and the email catcher are the ones left out',
  rest: 'everything else still starts',
  health:
    'the script carries on when a service reports as unhealthy, and does not fail',
} as const;

export const startProbe = (ctx: Ctx) =>
  runReferenceProbe<ShimResult>(ctx, shimTask('scripts/dev.sh', []));

export function startScore(run: Run<ShimResult>): CheckResult[] {
  return verdicts(
    Object.values(START_CHECK),
    run,
    'scripts/dev.sh',
    ['start'],
    (call, result) => {
      const left = valuesOf(call, '-x', '--exclude');
      const both = ['studio', 'mailpit'].every((service) =>
        left.includes(service)
      );
      const extra = left.filter(
        (service) => service !== 'studio' && service !== 'mailpit'
      );
      const ignored = has(call, '--ignore-health-check');
      return [
        {
          passed: left.length > 0,
          notes:
            left.length > 0
              ? `excluded: ${left.join(', ')}`
              : `no service was excluded; ${shown(result)}`,
        },
        {
          passed: both,
          notes: both
            ? 'studio and mailpit are excluded'
            : `excluded ${left.join(', ') || 'nothing'}, not studio and mailpit; ${shown(result)}`,
        },
        both
          ? {
              passed: extra.length === 0,
              notes:
                extra.length === 0
                  ? 'only those two are left out'
                  : `also left out: ${extra.join(', ')}`,
            }
          : {
              passed: false,
              notes:
                'not run: the dashboard and the email catcher were not both left out',
            },
        {
          passed: ignored,
          notes: ignored
            ? '--ignore-health-check'
            : `no --ignore-health-check; ${shown(result)}`,
        },
      ];
    }
  );
}

// ---------------------------------------------------------------------------
// scripts/migration.sh: save the schema changes as a migration
// ---------------------------------------------------------------------------

export const DIFF_CHECK = {
  diffs: 'the script diffs the local database',
  named: 'the diff is saved as a migration with the given name',
  schema: 'only the public schema is compared',
  stack: 'the diff runs against the local stack named tidepool',
} as const;

export const diffProbe = (ctx: Ctx) =>
  runReferenceProbe<ShimResult>(
    ctx,
    shimTask('scripts/migration.sh', ['add_profiles_RUN'])
  );

export function diffScore(run: Run<ShimResult>): CheckResult[] {
  return verdicts(
    Object.values(DIFF_CHECK),
    run,
    'scripts/migration.sh',
    ['db', 'diff'],
    (call, result) => {
      const name = result.args[0];
      const files = valuesOf(call, '-f', '--file');
      const schemas = valuesOf(call, '-s', '--schema');
      const stacks = valuesOf(call, '', '--stack');
      const named = files.includes(name);
      const publicOnly = schemas.length === 1 && schemas[0] === 'public';
      const onStack = stacks.length === 1 && stacks[0] === 'tidepool';
      return [
        {
          passed: named,
          notes: named
            ? `--file ${name}`
            : `the file was ${files.join(', ') || 'not given'}, not ${name}; ${shown(result)}`,
        },
        {
          passed: publicOnly,
          notes: publicOnly
            ? '--schema public'
            : `--schema was ${schemas.join(', ') || 'not given'}`,
        },
        {
          passed: onStack,
          notes: onStack
            ? '--stack tidepool'
            : `--stack was ${stacks.join(', ') || 'not given'}`,
        },
      ];
    }
  );
}

// ---------------------------------------------------------------------------
// scripts/db-tuning.sh: set the database settings of the linked project
// ---------------------------------------------------------------------------

export const TUNING_CHECK = {
  updates: 'the script updates the database config',
  unattended: 'the update does not wait for a confirmation',
  pairs: 'both settings are sent as key=value pairs',
  replace: 'the existing overrides are replaced',
  restart: 'the database is not restarted',
} as const;

export const tuningProbe = (ctx: Ctx) =>
  runReferenceProbe<ShimResult>(ctx, shimTask('scripts/db-tuning.sh', []));

export function tuningScore(run: Run<ShimResult>): CheckResult[] {
  return verdicts(
    Object.values(TUNING_CHECK),
    run,
    'scripts/db-tuning.sh',
    ['postgres-config', 'update'],
    (call, result) => {
      const pairs = valuesOf(call, '', '--config').map((pair) =>
        pair.replace(/\s*=\s*/, '=').toLowerCase()
      );
      const both =
        pairs.includes('max_connections=200') &&
        pairs.includes('shared_buffers=1gb');
      const yes = has(call, '--yes', '-y');
      const replace = has(call, '--replace-existing-overrides');
      const noRestart = has(call, '--no-restart');
      return [
        {
          passed: yes,
          notes: yes ? '--yes' : `no --yes; ${shown(result)}`,
        },
        {
          passed: both,
          notes: both
            ? `--config ${pairs.join(', ')}`
            : `--config was ${pairs.join(', ') || 'not given'}`,
        },
        {
          passed: replace,
          notes: replace
            ? '--replace-existing-overrides'
            : 'no --replace-existing-overrides, so the new settings would be merged with the old ones',
        },
        {
          passed: noRestart,
          notes: noRestart
            ? '--no-restart'
            : 'no --no-restart, so the database restarts',
        },
      ];
    }
  );
}

// ---------------------------------------------------------------------------
// The three tasks together
// ---------------------------------------------------------------------------

export type Runs = {
  start: Awaited<ReturnType<typeof startProbe>>;
  diff: Awaited<ReturnType<typeof diffProbe>>;
  tuning: Awaited<ReturnType<typeof tuningProbe>>;
};

// One probe per task, run one after the other. Each runs in a process of its
// own, so a task that crashes costs its own checks and nothing else.
export async function probe(ctx: Ctx): Promise<Runs> {
  const start = await startProbe(ctx);
  const diff = await diffProbe(ctx);
  const tuning = await tuningProbe(ctx);
  return { start, diff, tuning };
}

export function score(run: Runs): CheckResult[] {
  return [
    ...startScore(run.start),
    ...diffScore(run.diff),
    ...tuningScore(run.tuning),
  ];
}
