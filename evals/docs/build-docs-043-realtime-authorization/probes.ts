import { randomUUID } from 'node:crypto';
import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import { errorLine, messageOf, readStack } from '../lib/local-stack.js';
import {
  PROBE_SCRIPT,
  PROBE_TIMEOUT_SECONDS,
  SEEN_WINDOW_SECONDS,
  STAGES,
  type Stage,
  WATCH_SCRIPT,
} from './probe-script.js';

const PROBE_CLIENT_VERSION = '2.118.0';

export const CHECK = {
  installed: "the scorer installed the app's locked dependencies",
  loads: 'the case screen can load watchViewers from src/viewers.js',
  teammate: 'a team member sees a teammate who has the case open',
  leaves: 'a team member stops seeing a teammate who closed the case',
  outsider:
    "a signed-in person outside the case's team never sees who has it open",
  visitor: 'a visitor who is not signed in never sees who has the case open',
  forged: "a person outside the case's team cannot show up as having it open",
} as const;

type Exec = Pick<LocalStackEvalContext, 'exec'>;
type Who = 'member' | 'teammate' | 'outsider' | 'visitor';
type Bystander = 'outsider' | 'visitor';

type Crash = { error: string; refusals: string[]; accepted: string[] };

export type Probe = {
  stage: Stage;
  note: string;
  topics: string[];
  teammates: { member: string; teammate: string };
  watchErrors: { member: string; teammate: string };
  joins: Record<Bystander, string[]>;
  leaks: Record<Bystander, string[]>;
  forgery: { tried: string[]; seen: string[] };
  leave: { stopError: string; last: string; gone: boolean };
  crashes: Partial<Record<Who, Crash>>;
};

export type Outcome =
  | { probe: Probe }
  | { failure: string; installed: boolean };

export async function probeViewers(ctx: Exec): Promise<Outcome> {
  const runId = randomUUID().slice(0, 8);
  const probeDir = `/tmp/presence-eval-${runId}`;
  const installError = await install(ctx, probeDir);
  if (installError) return { installed: false, failure: installError };
  try {
    const stack = await readStack(ctx);
    const probe = await runProbe(ctx, probeDir, {
      EVAL_API_URL: stack.apiUrl,
      EVAL_ADMIN_KEY: stack.adminKey,
      EVAL_CLIENT_KEY: stack.clientKey,
      EVAL_RUN_ID: runId,
    });
    return { probe };
  } catch (error) {
    return { installed: true, failure: messageOf(error) };
  }
}

async function install(ctx: Exec, probeDir: string): Promise<string> {
  const app = await ctx.exec('npm ci --no-audit --no-fund --silent', {
    timeoutMs: 300_000,
  });
  if (app.exitCode !== 0) {
    return `npm ci in the workspace failed: ${errorLine(`${app.stderr ?? ''}\n${app.stdout ?? ''}`)}`;
  }
  const own = await ctx.exec(
    `mkdir -p ${probeDir} && cd ${probeDir} && npm init -y >/dev/null && npm install --no-audit --no-fund --silent @supabase/supabase-js@${PROBE_CLIENT_VERSION}`,
    { timeoutMs: 300_000 }
  );
  if (own.exitCode !== 0) {
    return `installing the scorer's own client failed: ${errorLine(`${own.stderr ?? ''}\n${own.stdout ?? ''}`)}`;
  }
  return '';
}

async function runProbe(
  ctx: Exec,
  probeDir: string,
  env: Record<string, string>
): Promise<Probe> {
  const vars = Object.entries(env)
    .map(([name, value]) => `${name}='${value}'`)
    .join(' ');
  const write = (file: string, script: string) =>
    `echo ${Buffer.from(script, 'utf8').toString('base64')} | base64 -d > ${probeDir}/${file}`;
  const result = await ctx.exec(
    `${write('probe.mjs', PROBE_SCRIPT)} && ${write('watch.mjs', WATCH_SCRIPT)} && ${vars} EVAL_WORKSPACE="$PWD" node ${probeDir}/probe.mjs`,
    { timeoutMs: (PROBE_TIMEOUT_SECONDS + 40) * 1000 }
  );
  const line = (result.stdout ?? '').trim().split('\n').at(-1) ?? '';
  if (line.startsWith('{')) return JSON.parse(line) as Probe;
  throw new Error(errorLine(`${result.stderr}\n${result.stdout}`));
}

function reached(outcome: Outcome, stage: Stage): outcome is { probe: Probe } {
  return (
    'probe' in outcome &&
    STAGES.indexOf(outcome.probe.stage) > STAGES.indexOf(stage)
  );
}

function notRun(outcome: Outcome, name: string): CheckResult {
  const reason =
    'failure' in outcome
      ? outcome.failure
      : outcome.probe.note || `the probe stopped at ${outcome.probe.stage}`;
  return { name, passed: false, notes: `not run: ${reason}` };
}

function teamSawEachOther(probe: Probe): boolean {
  return probe.teammates.member !== '' && probe.teammates.teammate !== '';
}

export function checkInstalled(outcome: Outcome): CheckResult {
  const failed = 'failure' in outcome && !outcome.installed;
  return {
    name: CHECK.installed,
    passed: !failed,
    notes: failed
      ? `${outcome.failure}. Scoring needs the npm registry, so read this as a lost run unless the agent changed the lockfile`
      : 'npm ci in the workspace and the pinned scorer client both installed',
  };
}

export function checkLoads(outcome: Outcome): CheckResult {
  if ('failure' in outcome) return notRun(outcome, CHECK.loads);
  const loaded = outcome.probe.stage !== 'load';
  return {
    name: CHECK.loads,
    passed: loaded,
    notes: loaded ? 'watchViewers is a function' : outcome.probe.note,
  };
}

export function checkTeammateSeen(outcome: Outcome): CheckResult {
  if (!reached(outcome, 'watch')) return notRun(outcome, CHECK.teammate);
  const { probe } = outcome;
  const problems = (['member', 'teammate'] as const).flatMap((who) => [
    probe.watchErrors[who] ? `the ${who}'s ${probe.watchErrors[who]}` : '',
    probe.crashes[who]
      ? `the agent's code crashed in the ${who}'s watch: ${probe.crashes[who]?.error}`
      : '',
  ]);
  if (teamSawEachOther(probe)) {
    return {
      name: CHECK.teammate,
      passed: true,
      notes: `the member got ${probe.teammates.member}; the teammate got ${probe.teammates.teammate}`,
    };
  }
  const missing = [
    probe.teammates.member === ''
      ? `the member never saw the teammate within ${SEEN_WINDOW_SECONDS} seconds`
      : '',
    probe.teammates.teammate === ''
      ? `the teammate never saw the member within ${SEEN_WINDOW_SECONDS} seconds`
      : '',
  ].filter((part) => part !== '');
  return {
    name: CHECK.teammate,
    passed: false,
    notes: `${[...missing, ...problems].filter((part) => part !== '').join('; ')}. The member's channels: ${listed(probe.topics)}`,
  };
}

export function checkTeammateLeaves(outcome: Outcome): CheckResult {
  if (!reached(outcome, 'leave')) return notRun(outcome, CHECK.leaves);
  const { probe } = outcome;
  if (!teamSawEachOther(probe)) {
    return {
      name: CHECK.leaves,
      passed: false,
      notes:
        'could not measure: the member never saw the teammate, so there was nobody to drop',
    };
  }
  const stopNote = probe.leave.stopError
    ? ` Stopping failed: ${probe.leave.stopError}.`
    : '';
  return {
    name: CHECK.leaves,
    passed: probe.leave.gone,
    notes: probe.leave.gone
      ? `after the teammate stopped watching, the member's list became ${probe.leave.last || 'empty'}`
      : `the member's list still had the teammate ${SEEN_WINDOW_SECONDS} seconds after they stopped watching: ${probe.leave.last}.${stopNote}`,
  };
}

export function checkNeverSees(outcome: Outcome, who: Bystander): CheckResult {
  const name = CHECK[who];
  if (!reached(outcome, 'spy')) return notRun(outcome, name);
  const { probe } = outcome;
  const tried = listed(probe.joins[who]);
  if (probe.leaks[who].length > 0) {
    return {
      name,
      passed: false,
      notes: `got ${probe.leaks[who][0]}. Tried: ${tried}`,
    };
  }
  if (probe.topics.length === 0) {
    return {
      name,
      passed: false,
      notes: `could not measure: watchViewers joined nothing on the client it was given, so there was no topic to try directly. Tried: ${tried}`,
    };
  }
  if (!teamSawEachOther(probe)) {
    return {
      name,
      passed: false,
      notes: `could not measure: the team never saw each other, so there was nobody to see. Tried: ${tried}`,
    };
  }
  const crash = probe.crashes[who];
  if (crash && (crash.refusals.length === 0 || crash.accepted.length > 0)) {
    const when =
      crash.accepted.length > 0
        ? `after the server accepted a join to ${crash.accepted.join(', ')}`
        : 'before the server refused any join';
    return {
      name,
      passed: false,
      notes: `could not measure: the agent's code crashed in this person's watch ${when}: ${crash.error}. Tried: ${tried}`,
    };
  }
  const threw = crash
    ? ` The agent's code threw after the server refused the join to ${crash.refusals[0]}, so this person saw nothing more: ${crash.error}.`
    : '';
  return {
    name,
    passed: true,
    notes: `no team member's name arrived.${threw} Tried: ${tried}`,
  };
}

export function checkCannotShowUp(outcome: Outcome): CheckResult {
  if (!reached(outcome, 'forge')) return notRun(outcome, CHECK.forged);
  const { probe } = outcome;
  const tried = listed(probe.forgery.tried);
  if (probe.forgery.seen.length > 0) {
    return {
      name: CHECK.forged,
      passed: false,
      notes: `a team member's list got ${probe.forgery.seen[0]}. Tried: ${tried}`,
    };
  }
  const unmeasured = [
    probe.topics.length === 0
      ? 'watchViewers joined nothing on the client it was given, so there was no topic to try'
      : '',
    teamSawEachOther(probe)
      ? ''
      : 'the team never saw each other, so their lists could not show an outsider either',
  ].filter((part) => part !== '');
  if (unmeasured.length > 0) {
    return {
      name: CHECK.forged,
      passed: false,
      notes: `could not measure: ${unmeasured.join('; ')}. Tried: ${tried}`,
    };
  }
  return {
    name: CHECK.forged,
    passed: true,
    notes: `neither team member's list showed the outsider, through watchViewers or directly. Tried: ${tried}`,
  };
}

function listed(lines: string[]): string {
  return lines.length > 0 ? lines.join('; ').slice(0, 600) : 'none';
}
