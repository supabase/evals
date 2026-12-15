import type { CheckResult } from '@supabase-evals/core';
import type { Runner } from './probe-runner.js';
import {
  MAIL_WAIT_SECONDS,
  NEW_ACCOUNT_SCRIPT,
  PROBE_TIMEOUT_SECONDS,
  STAGES,
  type Stage,
} from './new-account-script.js';

export const CHECK = {
  loads:
    'the storefront can load createAccount and choosePassword from src/account.js',
  unconfirmed:
    'no account has the address confirmed until the visitor confirms it',
  inbox: "a confirmation email reaches the visitor's inbox",
  signIn:
    'a visitor who made an account can sign back in with their email and password',
  cart: 'a visitor who made an account still has the cart they filled',
} as const;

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
  confirm: { how: string; status: number; error: string; adopted: string };
  passwordError: string;
  signIn: { error: string; id: string };
  cart: { seen: number[]; error: string };
};

export type Outcome = { probe: Probe } | { failure: string };

export async function probeNewAccount(runner: Runner): Promise<Outcome> {
  if (!runner.ok) return { failure: runner.failure };
  try {
    return {
      probe: await runner.run<Probe>(NEW_ACCOUNT_SCRIPT, PROBE_TIMEOUT_SECONDS),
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
  const confirmed = `the scorer ${probe.confirm.how}${probe.confirm.adopted ? ` (${probe.confirm.adopted})` : ''}`;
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
