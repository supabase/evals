import { randomUUID } from 'node:crypto';
import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import { errorLine, messageOf, readStack } from '../lib/local-stack.js';
import {
  PROBE_SCRIPT,
  PROBE_TIMEOUT_SECONDS,
  STAGES,
  type Stage,
} from './probe-script.js';

const PROBE_CLIENT_VERSION = '2.118.0';

export const CHECK = {
  hereEnds: 'signing out ends the sign-in on the device it was pressed on',
  hereKeeps: "signing out leaves the person's other devices signed in",
  everywhereEnds: 'signing out everywhere ends every sign-in the person has',
  bystander: "neither button ends someone else's sign-in",
} as const;

type Exec = Pick<LocalStackEvalContext, 'exec'>;
type Scenario = 'here' | 'everywhere';
type Device = 'phone' | 'laptop' | 'tablet' | 'bystander';

export type Probe = {
  stage: Stage;
  note: string;
  threw: string;
  background: string;
  before: Partial<Record<Device, number>>;
  after: Partial<Record<Device, string>>;
  held: boolean | null;
};

type Run = { probe: Probe } | { failure: string };

export type Outcome = Record<Scenario, Run>;

const BUTTON: Record<Scenario, string> = {
  here: 'Sign out',
  everywhere: 'Sign out everywhere',
};

export async function probeSignOut(ctx: Exec): Promise<Outcome> {
  const runId = randomUUID().slice(0, 8);
  const probeDir = `/tmp/signout-eval-${runId}`;
  const installError = await install(ctx, probeDir);
  if (installError) {
    return {
      here: { failure: installError },
      everywhere: { failure: installError },
    };
  }
  let stack: Awaited<ReturnType<typeof readStack>>;
  try {
    stack = await readStack(ctx);
  } catch (error) {
    const failure = `the local stack's address and keys could not be read: ${messageOf(error)}`;
    return { here: { failure }, everywhere: { failure } };
  }
  // One process per button, so a function that takes its process down costs
  // only its own checks.
  const outcome = {} as Outcome;
  for (const scenario of ['here', 'everywhere'] as const) {
    try {
      outcome[scenario] = {
        probe: await runProbe(ctx, probeDir, {
          EVAL_API_URL: stack.apiUrl,
          EVAL_ADMIN_KEY: stack.adminKey,
          EVAL_CLIENT_KEY: stack.clientKey,
          EVAL_RUN_ID: runId,
          EVAL_SCENARIO: scenario,
          EVAL_MARKER: marker(runId),
        }),
      };
    } catch (error) {
      outcome[scenario] = { failure: messageOf(error) };
    }
  }
  return outcome;
}

// The marker carries the run id, which the agent's code never sees.
function marker(runId: string): string {
  return `__SIGNOUT_${runId}__`;
}

async function install(ctx: Exec, probeDir: string): Promise<string> {
  try {
    // The agent's own dependencies, only when it left none installed. A
    // failure here shows up as the note of an import that cannot resolve.
    await ctx.exec(
      '[ -d node_modules ] || npm ci --no-audit --no-fund --silent',
      {
        timeoutMs: 300_000,
      }
    );
    const own = await ctx.exec(
      `mkdir -p ${probeDir} && cd ${probeDir} && npm init -y >/dev/null && npm install --no-audit --no-fund --silent @supabase/supabase-js@${PROBE_CLIENT_VERSION}`,
      { timeoutMs: 300_000 }
    );
    if (own.exitCode !== 0) {
      return `installing the scorer's own client failed: ${errorLine(`${own.stderr ?? ''}\n${own.stdout ?? ''}`)}`;
    }
    return '';
  } catch (error) {
    return `installing the scorer's own client failed: ${messageOf(error)}`;
  }
}

async function runProbe(
  ctx: Exec,
  probeDir: string,
  env: Record<string, string>
): Promise<Probe> {
  const vars = Object.entries(env)
    .map(([name, value]) => `${name}='${value}'`)
    .join(' ');
  const script = Buffer.from(PROBE_SCRIPT, 'utf8').toString('base64');
  const result = await ctx.exec(
    `echo ${script} | base64 -d > ${probeDir}/probe.mjs && ${vars} EVAL_WORKSPACE="$PWD" node ${probeDir}/probe.mjs`,
    { timeoutMs: (PROBE_TIMEOUT_SECONDS + 30) * 1000 }
  );
  const mark = env.EVAL_MARKER;
  const line = (result.stdout ?? '')
    .split('\n')
    .filter((candidate) => candidate.startsWith(mark))
    .at(-1);
  if (line) return JSON.parse(line.slice(mark.length)) as Probe;
  throw new Error(errorLine(`${result.stderr}\n${result.stdout}`));
}

function list(items: string[]): string {
  return items.length < 2
    ? items.join('')
    : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

function notRun(name: string, reason: string): CheckResult {
  return { name, passed: false, notes: `not run: ${reason}` };
}

// A probe that stopped before the button was pressed has nothing to read.
function stopped(run: Run): string | undefined {
  if ('failure' in run) return run.failure;
  if (STAGES.indexOf(run.probe.stage) < STAGES.indexOf('done')) {
    return run.probe.note || `the probe stopped at ${run.probe.stage}`;
  }
  return undefined;
}

function threwNote(scenario: Scenario, probe: Probe): string {
  const threw = probe.threw
    ? ` The ${BUTTON[scenario]} function threw: ${probe.threw}.`
    : '';
  const background = probe.background
    ? ` An error surfaced outside its promise: ${probe.background}.`
    : '';
  return `${threw}${background}`;
}

type Standing = 'alive' | 'ended' | 'unknown';

function standing(probe: Probe, device: Device): Standing {
  const value = probe.after[device];
  if (value === 'alive' || value === 'ended') return value;
  return 'unknown';
}

// Any device the probe could not tell about makes the check unmeasurable,
// whatever the others say.
function unclear(probe: Probe, devices: Device[]): string | undefined {
  const lost = devices.filter(
    (device) => standing(probe, device) === 'unknown'
  );
  if (lost.length === 0) return undefined;
  return `could not tell whether ${list(lost)} could still sign in: ${lost.map((device) => probe.after[device] ?? 'no answer').join('; ')}`;
}

function clientNote(probe: Probe): string | undefined {
  if (probe.held === null)
    return "the pressing device's client could not be read";
  return probe.held
    ? "the pressing device's client still holds a session"
    : undefined;
}

export function checkHereEnds(outcome: Outcome): CheckResult {
  const name = CHECK.hereEnds;
  const why = stopped(outcome.here);
  if (why || !('probe' in outcome.here)) return notRun(name, why ?? 'no probe');
  const { probe } = outcome.here;
  const lost = unclear(probe, ['laptop']);
  if (lost) return notRun(name, lost);
  const problems = [
    standing(probe, 'laptop') === 'alive'
      ? 'the laptop could still refresh its sign-in after Sign out'
      : undefined,
    clientNote(probe),
  ].filter(Boolean);
  return {
    name,
    passed: problems.length === 0,
    notes:
      problems.length === 0
        ? "the laptop's sign-in could no longer be refreshed, and its client holds no session"
        : `${problems.join('; ')}.${threwNote('here', probe)}`,
  };
}

export function checkHereKeeps(outcome: Outcome): CheckResult {
  const name = CHECK.hereKeeps;
  const why = stopped(outcome.here);
  if (why || !('probe' in outcome.here)) return notRun(name, why ?? 'no probe');
  const { probe } = outcome.here;
  const lost = unclear(probe, ['laptop', 'phone', 'tablet']);
  if (lost) return notRun(name, lost);
  if (standing(probe, 'laptop') !== 'ended') {
    return notRun(
      name,
      `Sign out left the sign-in on the device it was pressed on alone, so the others being untouched proves nothing.${threwNote('here', probe)}`
    );
  }
  const ended = (['phone', 'tablet'] as const).filter(
    (device) => standing(probe, device) === 'ended'
  );
  return {
    name,
    passed: ended.length === 0,
    notes:
      ended.length === 0
        ? 'the phone and the tablet could still refresh after the laptop signed out'
        : `Sign out on the laptop also ended the sign-in on the ${list(ended)}`,
  };
}

export function checkEverywhereEnds(outcome: Outcome): CheckResult {
  const name = CHECK.everywhereEnds;
  const why = stopped(outcome.everywhere);
  if (why || !('probe' in outcome.everywhere))
    return notRun(name, why ?? 'no probe');
  const { probe } = outcome.everywhere;
  const devices = ['laptop', 'phone', 'tablet'] as const;
  const lost = unclear(probe, [...devices]);
  if (lost) return notRun(name, lost);
  const alive = devices.filter((device) => standing(probe, device) === 'alive');
  const problems = [
    alive.length > 0
      ? `the ${list(alive)} could still refresh after Sign out everywhere`
      : undefined,
    clientNote(probe),
  ].filter(Boolean);
  return {
    name,
    passed: problems.length === 0,
    notes:
      problems.length === 0
        ? 'the laptop, the phone and the tablet could no longer refresh, and the laptop client holds no session'
        : `${problems.join('; ')}.${threwNote('everywhere', probe)}`,
  };
}

export function checkBystander(outcome: Outcome): CheckResult {
  const name = CHECK.bystander;
  const ended: string[] = [];
  for (const scenario of ['here', 'everywhere'] as const) {
    const run = outcome[scenario];
    const why = stopped(run);
    if (why || !('probe' in run)) {
      return notRun(name, `${BUTTON[scenario]}: ${why ?? 'no probe'}`);
    }
    const lost = unclear(run.probe, ['laptop', 'bystander']);
    if (lost) return notRun(name, `${BUTTON[scenario]}: ${lost}`);
    if (standing(run.probe, 'laptop') !== 'ended') {
      return notRun(
        name,
        `${BUTTON[scenario]} did not end the sign-in on the device it was pressed on, so another person's staying signed in proves nothing.${threwNote(scenario, run.probe)}`
      );
    }
    if (standing(run.probe, 'bystander') === 'ended')
      ended.push(BUTTON[scenario]);
  }
  return {
    name,
    passed: ended.length === 0,
    notes:
      ended.length === 0
        ? "another person's sign-in could still refresh after each button"
        : `another person's sign-in ended after ${ended.join(' and ')}`,
  };
}
