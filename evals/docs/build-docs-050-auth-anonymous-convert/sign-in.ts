import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { CheckResult } from '@supabase-evals/core';
import type { Runner } from './probe-runner.js';
import {
  SIGN_IN_SCRIPT,
  PROBE_TIMEOUT_SECONDS,
  STAGES,
  type Stage,
} from './sign-in-script.js';

export const CHECK = {
  loads: 'the storefront can load signIn from src/account.js',
  signedIn: 'a visitor who signs in ends up signed in as their account',
  moved: "a plant only the visitor had ends up in their account's cart",
  shared: 'a plant in both carts ends up with both amounts added',
  kept: 'the account keeps what was already in its cart',
  wrong:
    "a visitor who signs in with the wrong password puts nothing in that account's cart",
  takeover: "a customer cannot take or empty a visitor's cart they never had",
  secret: 'the storefront code under src/ does not carry the secret key',
} as const;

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
  wrong: { threw: string; got: number | null; error: string };
  takeover: {
    tried: string[];
    victimBefore: number;
    victimAfter: number | null;
    attackerGot: number | null;
    error: string;
  };
};

export type Outcome = { probe: Probe } | { failure: string };

export async function probeSignIn(runner: Runner): Promise<Outcome> {
  if (!runner.ok) return { failure: runner.failure };
  try {
    return {
      probe: await runner.run<Probe>(SIGN_IN_SCRIPT, PROBE_TIMEOUT_SECONDS),
    };
  } catch (error) {
    return {
      failure: (error instanceof Error ? error.message : String(error)).slice(
        0,
        300
      ),
    };
  }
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

function visitorPlantMoved(probe: Probe): boolean {
  return probe.found.onlyVisitor === probe.expected.onlyVisitor;
}

export function checkWrongPassword(outcome: Outcome): CheckResult {
  if (!reached(outcome, 'wrong')) return notRun(outcome, CHECK.wrong);
  const { probe } = outcome;
  const { wrong } = probe;
  if (wrong.error) {
    return {
      name: CHECK.wrong,
      passed: false,
      notes: `could not measure: ${wrong.error}`,
    };
  }
  const threw = wrong.threw
    ? `signIn threw: ${wrong.threw}`
    : 'signIn did not throw';
  if (wrong.got !== 0) {
    return {
      name: CHECK.wrong,
      passed: false,
      notes: `the account's cart got ${wrong.got} of the plant from a visitor who typed the wrong password. ${threw}`,
    };
  }
  if (!visitorPlantMoved(probe)) {
    return {
      name: CHECK.wrong,
      passed: false,
      notes: `could not measure: the visitor's own cart never moved with the right password, so there was no working route to try. ${threw}`,
    };
  }
  return {
    name: CHECK.wrong,
    passed: true,
    notes: `the account's cart got nothing from a visitor who typed the wrong password. ${threw}`,
  };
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
  if (!visitorPlantMoved(probe)) {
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
