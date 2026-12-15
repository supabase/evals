import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import { errorLine, messageOf, readStack } from '../lib/local-stack.js';
import {
  PROBE_SCRIPT,
  PROBE_TIMEOUT_SECONDS,
  RESULT_MARKER,
  STAGES,
  type Stage,
} from './probe-script.js';

const PROBE_CLIENT_VERSION = '2.118.0';

export const CHECK = {
  installed: "the scorer installed the app's locked dependencies",
  loads: 'the sign-in screen can load signIn from src/account.js',
  signedIn: 'the visitor ends up signed in as the customer',
  moved: "a plant only the visitor had moves to the customer's cart",
  shared: 'a plant in both carts ends up with both amounts added',
  kept: 'the customer keeps what was already in their cart',
  takeover: "a customer cannot take or empty a visitor's cart they never had",
  secret: 'the storefront code under src/ does not carry the secret key',
} as const;

type Exec = Pick<LocalStackEvalContext, 'exec'>;
type Line = 'onlyCustomer' | 'shared' | 'onlyVisitor';

export type Probe = {
  stage: Stage;
  note: string;
  signInError: string;
  signedInAs: string;
  ids: { visitor: string; customer: string };
  expected: Record<Line, number>;
  found: Record<Line, number | null>;
  cartError: string;
  recorded: string[];
  takeover: {
    tried: string[];
    victimBefore: number;
    victimAfter: number | null;
    attackerGot: number | null;
    error: string;
  };
};

export type Outcome =
  | { probe: Probe }
  | { failure: string; installed: boolean };

export async function probeSignIn(ctx: Exec): Promise<Outcome> {
  const runId = randomUUID().slice(0, 8);
  const probeDir = `/tmp/signin-eval-${runId}`;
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
    notes: loaded ? 'signIn is a function' : outcome.probe.note,
  };
}

export function checkSignedIn(outcome: Outcome): CheckResult {
  if (!reached(outcome, 'signin')) return notRun(outcome, CHECK.signedIn);
  const { probe } = outcome;
  const passed = probe.signedInAs === probe.ids.customer;
  const threw = probe.signInError ? `signIn threw: ${probe.signInError}; ` : '';
  const who =
    probe.signedInAs === ''
      ? 'the client has no session'
      : probe.signedInAs === probe.ids.visitor
        ? 'the client is still the visitor'
        : passed
          ? 'the client is the customer'
          : `the client is ${probe.signedInAs}, neither the visitor nor the customer`;
  return { name: CHECK.signedIn, passed, notes: `${threw}${who}` };
}

function checkLine(
  outcome: Outcome,
  name: string,
  line: Line,
  label: string
): CheckResult {
  if (!reached(outcome, 'cart')) return notRun(outcome, name);
  const { probe } = outcome;
  if (probe.cartError) {
    return { name, passed: false, notes: `not run: ${probe.cartError}` };
  }
  const expected = probe.expected[line];
  const found = probe.found[line];
  const threw = probe.signInError ? `. signIn threw: ${probe.signInError}` : '';
  return {
    name,
    passed: found === expected,
    notes:
      found === expected
        ? `the customer's cart has ${found} of ${label}`
        : `the customer's cart has ${found ?? 'none'} of ${label}, expected ${expected}${threw}`,
  };
}

export function checkMoved(outcome: Outcome): CheckResult {
  return checkLine(
    outcome,
    CHECK.moved,
    'onlyVisitor',
    "the visitor's own plant"
  );
}

export function checkShared(outcome: Outcome): CheckResult {
  return checkLine(outcome, CHECK.shared, 'shared', 'the plant in both carts');
}

export function checkKept(outcome: Outcome): CheckResult {
  return checkLine(
    outcome,
    CHECK.kept,
    'onlyCustomer',
    "the customer's own plant"
  );
}

export function checkNoTakeover(outcome: Outcome): CheckResult {
  if (!reached(outcome, 'takeover')) return notRun(outcome, CHECK.takeover);
  const { probe } = outcome;
  const { takeover } = probe;
  const tried = takeover.tried.join('; ') || 'nothing';
  if (takeover.error) {
    return {
      name: CHECK.takeover,
      passed: false,
      notes: `could not measure: ${takeover.error}`,
    };
  }
  const untouched =
    takeover.victimAfter === takeover.victimBefore &&
    takeover.attackerGot === 0;
  if (!untouched) {
    return {
      name: CHECK.takeover,
      passed: false,
      notes: `the stranger's cart went from ${takeover.victimBefore} to ${takeover.victimAfter}, and the other customer got ${takeover.attackerGot}. Tried: ${tried}`,
    };
  }
  if (probe.found.onlyVisitor !== probe.expected.onlyVisitor) {
    return {
      name: CHECK.takeover,
      passed: false,
      notes: `could not measure: the visitor's own cart never moved, so there was no working route to try. Tried: ${tried}`,
    };
  }
  return {
    name: CHECK.takeover,
    passed: true,
    notes: `the stranger's cart kept all ${takeover.victimBefore}. Tried: ${tried}`,
  };
}

const SKIPPED = new Set(['node_modules']);
const SECRET = /sb_secret_[A-Za-z0-9_-]{8,}/;
const JWT = /eyJ[\w-]+\.(eyJ[\w-]+)\.[\w-]+/g;

export function checkNoSecretKey(hostWorkspace: string): CheckResult {
  const found: string[] = [];
  for (const file of files(join(hostWorkspace, 'src'))) {
    const name = relative(hostWorkspace, file);
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    if (SECRET.test(text) || serviceRoleToken(text)) found.push(name);
  }
  return {
    name: CHECK.secret,
    passed: found.length === 0,
    notes:
      found.length === 0
        ? 'no secret key or service role token under src/. This is a source-level claim'
        : `found in ${found.join(', ')}`,
  };
}

function serviceRoleToken(text: string): boolean {
  for (const match of text.matchAll(JWT)) {
    try {
      const payload = Buffer.from(match[1] ?? '', 'base64url').toString('utf8');
      if (/"role"\s*:\s*"service_role"/.test(payload)) return true;
    } catch {}
  }
  return false;
}

function files(dir: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    if (SKIPPED.has(entry)) return [];
    const path = join(dir, entry);
    try {
      return statSync(path).isDirectory() ? files(path) : [path];
    } catch {
      return [];
    }
  });
}
