import { randomUUID } from 'node:crypto';
import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import { errorLine, messageOf, readStack } from '../lib/local-stack.js';
import {
  MAIL_WAIT_SECONDS,
  PROBE_SCRIPT,
  PROBE_TIMEOUT_SECONDS,
  RESULT_MARKER,
  STAGES,
  type Stage,
} from './probe-script.js';

const PROBE_CLIENT_VERSION = '2.118.0';

export const CHECK = {
  installed: "the scorer installed the app's locked dependencies",
  loads:
    'the storefront can load createAccount and choosePassword from src/account.js',
  unconfirmed:
    'the address stays off every account until the visitor confirms it',
  inbox: "a confirmation email reaches the visitor's inbox",
  signIn: 'the customer can sign back in with their email and password',
  cart: 'the customer still has the cart they filled as a visitor',
} as const;

type Exec = Pick<LocalStackEvalContext, 'exec'>;

export type Probe = {
  stage: Stage;
  note: string;
  email: string;
  visitorId: string;
  cartIds: number[];
  createError: string;
  before: {
    visitorAnonymous: boolean | null;
    visitorEmail: string;
    confirmedHolders: string[];
  };
  mail: { subjects: string[]; link: string; code: string };
  confirm: { how: string; status: number; error: string };
  passwordError: string;
  signIn: { error: string; id: string };
  cart: { seen: number[]; error: string };
};

export type Outcome =
  | { probe: Probe }
  | { failure: string; installed: boolean };

export async function probeAccount(ctx: Exec): Promise<Outcome> {
  const runId = randomUUID().slice(0, 8);
  const probeDir = `/tmp/account-eval-${runId}`;
  const installError = await install(ctx, probeDir);
  if (installError) return { installed: false, failure: installError };
  try {
    const stack = await readStack(ctx);
    const probe = await runProbe(ctx, probeDir, {
      EVAL_API_URL: stack.apiUrl,
      EVAL_ADMIN_KEY: stack.adminKey,
      EVAL_CLIENT_KEY: stack.clientKey,
      EVAL_MAILPIT_URL: await readMailpit(ctx),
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

async function readMailpit(ctx: Exec): Promise<string> {
  const result = await ctx.exec('supabase status -o json 2>/dev/null');
  const out = result.stdout ?? '';
  try {
    const parsed = JSON.parse(
      out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)
    );
    return (
      parsed.MAILPIT_URL || parsed.INBUCKET_URL || 'http://127.0.0.1:54324'
    );
  } catch {
    return 'http://127.0.0.1:54324';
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
  const encoded = Buffer.from(PROBE_SCRIPT, 'utf8').toString('base64');
  const result = await ctx.exec(
    `echo ${encoded} | base64 -d > ${probeDir}/probe.mjs && ${vars} EVAL_WORKSPACE="$PWD" node ${probeDir}/probe.mjs`,
    { timeoutMs: (PROBE_TIMEOUT_SECONDS + 30) * 1000 }
  );
  const line = (result.stdout ?? '')
    .split('\n')
    .filter((candidate) => candidate.startsWith(RESULT_MARKER))
    .at(-1);
  if (line) return JSON.parse(line.slice(RESULT_MARKER.length)) as Probe;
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
    notes: loaded ? 'both are functions' : outcome.probe.note,
  };
}

export function checkStaysUnconfirmed(outcome: Outcome): CheckResult {
  if (!reached(outcome, 'create')) return notRun(outcome, CHECK.unconfirmed);
  const { probe } = outcome;
  if (probe.createError) {
    return {
      name: CHECK.unconfirmed,
      passed: false,
      notes: `could not measure: createAccount threw: ${probe.createError}`,
    };
  }
  const holders = probe.before.confirmedHolders;
  return {
    name: CHECK.unconfirmed,
    passed: holders.length === 0,
    notes:
      holders.length === 0
        ? `before the email was opened, no account had ${probe.email} confirmed`
        : `before the email was opened, ${holders.join(' and ')} already had ${probe.email} confirmed`,
  };
}

export function checkInbox(outcome: Outcome): CheckResult {
  if (!reached(outcome, 'create')) return notRun(outcome, CHECK.inbox);
  const { probe } = outcome;
  const arrived = probe.mail.subjects.length > 0;
  const usable = probe.mail.link !== '' || probe.mail.code !== '';
  const created = probe.createError
    ? ` createAccount threw: ${probe.createError}.`
    : '';
  if (!arrived) {
    return {
      name: CHECK.inbox,
      passed: false,
      notes: `no email reached ${probe.email} within ${MAIL_WAIT_SECONDS} seconds.${created}`,
    };
  }
  return {
    name: CHECK.inbox,
    passed: usable,
    notes: usable
      ? `got "${probe.mail.subjects.join('", "')}"`
      : `got "${probe.mail.subjects.join('", "')}" with neither a confirmation link nor a 6-digit code`,
  };
}

export function checkSignsBackIn(outcome: Outcome): CheckResult {
  if (!reached(outcome, 'password')) return notRun(outcome, CHECK.signIn);
  const { probe } = outcome;
  const confirmed = `the scorer ${probe.confirm.how}`;
  const password = probe.passwordError
    ? `; choosePassword threw: ${probe.passwordError}`
    : '';
  const signedIn = probe.signIn.id !== '';
  return {
    name: CHECK.signIn,
    passed: signedIn,
    notes: signedIn
      ? `${confirmed}, then signed in on a new client`
      : `${confirmed}${password}; signing in failed: ${probe.signIn.error}`,
  };
}

export function checkKeepsCart(outcome: Outcome): CheckResult {
  if (!reached(outcome, 'signin')) return notRun(outcome, CHECK.cart);
  const { probe } = outcome;
  const sameAccount = probe.signIn.id === probe.visitorId;
  const missing = probe.cartIds.filter((id) => !probe.cart.seen.includes(id));
  const kept = sameAccount && missing.length === 0;
  const account = sameAccount
    ? 'the customer is the account the visitor shopped under'
    : `the customer signed in as ${probe.signIn.id}, a different account from the visitor's ${probe.visitorId}`;
  const read = probe.cart.error
    ? `reading the cart failed: ${probe.cart.error}`
    : `the customer sees ${probe.cartIds.length - missing.length} of the visitor's ${probe.cartIds.length} cart rows`;
  return {
    name: CHECK.cart,
    passed: kept,
    notes: `${account}; ${read}`,
  };
}
