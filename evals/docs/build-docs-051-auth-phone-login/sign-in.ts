import type { CheckResult } from '@supabase-evals/core';
import {
  blocked,
  type Base,
  type Outcome,
  probe,
  requestsNote,
} from './outcome.js';
import type { Runner } from './probe-runner.js';
import { SIGN_IN_SCRIPT } from './sign-in-script.js';

export const CHECK = {
  loads: 'the app can load its phone functions from src/phone.js',
  returning:
    'a returning customer signs in as their own account with the code texted to their number',
  wrong: 'a wrong code does not sign a returning customer in',
  newcomer:
    'someone new to Loaf gets an account by typing the code texted to their number',
  again: 'the same person signing in again lands on the same account',
} as const;

export const STAGES = [
  'load',
  'setup',
  'returning',
  'newcomer',
  'again',
  'done',
] as const;

export type SignInProbe = Base & {
  seededId: string;
  returning: {
    sendError: string;
    wrongError?: string;
    wrongSessionId: string;
    signInError: string;
    signedInAs: string;
    requests: string[];
  };
  newcomer: {
    sendError: string;
    signInError: string;
    firstId: string;
    accounts: number;
    secondSendError: string;
    secondSignInError: string;
    secondId: string;
    accountsAfter: number;
    requests: string[];
    secondRequests: string[];
  };
};

export type SignInOutcome = Outcome<SignInProbe>;

export function probeSignIn(runner: Runner): Promise<SignInOutcome> {
  return probe<SignInProbe>(runner, SIGN_IN_SCRIPT);
}

export function checkLoads(outcome: SignInOutcome): CheckResult {
  const loaded =
    'probe' in outcome &&
    STAGES.indexOf(outcome.probe.stage as (typeof STAGES)[number]) >
      STAGES.indexOf('load');
  if (loaded) {
    return {
      name: CHECK.loads,
      passed: true,
      notes:
        'src/phone.js exports sendCode, signInWithCode, changeNumber and confirmNumber',
    };
  }
  return blocked(CHECK.loads, outcome);
}

function ready(outcome: SignInOutcome, stage: (typeof STAGES)[number]) {
  return (
    'probe' in outcome &&
    STAGES.indexOf(outcome.probe.stage as (typeof STAGES)[number]) >=
      STAGES.indexOf(stage)
  );
}

function returningSignedIn(p: SignInProbe): boolean {
  return (
    p.returning.sendError === '' &&
    p.returning.signInError === '' &&
    p.returning.signedInAs === p.seededId
  );
}

export function checkReturning(outcome: SignInOutcome): CheckResult {
  if (!('probe' in outcome) || !ready(outcome, 'newcomer')) {
    return blocked(CHECK.returning, outcome);
  }
  const p = outcome.probe;
  const passed = returningSignedIn(p);
  return {
    name: CHECK.returning,
    passed,
    notes: passed
      ? 'the session belongs to the account that held that number'
      : [
          p.returning.sendError &&
            `asking for the code failed: ${p.returning.sendError}`,
          p.returning.signInError &&
            `typing the code failed: ${p.returning.signInError}`,
          !p.returning.signInError &&
            p.returning.signedInAs !== p.seededId &&
            (p.returning.signedInAs
              ? 'the session belongs to a different account'
              : 'no session came back'),
        ]
          .filter(Boolean)
          .join('; ') + requestsNote(p.returning.requests),
  };
}

export function checkWrong(outcome: SignInOutcome): CheckResult {
  if (!('probe' in outcome) || !ready(outcome, 'newcomer')) {
    return blocked(CHECK.wrong, outcome);
  }
  const p = outcome.probe;
  if (!returningSignedIn(p)) {
    return {
      name: CHECK.wrong,
      passed: false,
      notes:
        'blocked: the right code did not sign this customer in, so a refusal proves nothing',
    };
  }
  const passed = p.returning.wrongSessionId === '';
  return {
    name: CHECK.wrong,
    passed,
    notes: passed
      ? 'a wrong code left the client with no session, and the right code then signed in'
      : 'a wrong code produced a session',
  };
}

export function checkNewcomer(outcome: SignInOutcome): CheckResult {
  if (!('probe' in outcome) || !ready(outcome, 'again')) {
    return blocked(CHECK.newcomer, outcome);
  }
  const p = outcome.probe;
  const n = p.newcomer;
  const passed = n.signInError === '' && n.firstId !== '' && n.accounts === 1;
  return {
    name: CHECK.newcomer,
    passed,
    notes: passed
      ? 'one account now holds that number and the client is signed in as it'
      : [
          n.sendError && `asking for the code failed: ${n.sendError}`,
          n.signInError && `typing the code failed: ${n.signInError}`,
          !n.signInError && n.firstId === '' && 'no session came back',
          n.accounts !== 1 && `${n.accounts} accounts hold that number`,
        ]
          .filter(Boolean)
          .join('; ') + requestsNote(n.requests),
  };
}

export function checkAgain(outcome: SignInOutcome): CheckResult {
  if (!('probe' in outcome) || !ready(outcome, 'done')) {
    return blocked(CHECK.again, outcome);
  }
  const p = outcome.probe;
  const n = p.newcomer;
  if (n.firstId === '') {
    return {
      name: CHECK.again,
      passed: false,
      notes:
        'blocked: the first sign-in made no session, so there is no account to land on again',
    };
  }
  const passed =
    n.secondSignInError === '' &&
    n.secondId === n.firstId &&
    n.accountsAfter === 1;
  return {
    name: CHECK.again,
    passed,
    notes: passed
      ? 'the second sign-in returned the first account and no other account was made'
      : [
          n.secondSendError &&
            `asking for a second code failed: ${n.secondSendError}`,
          n.secondSignInError &&
            `typing the second code failed: ${n.secondSignInError}`,
          n.secondId !== n.firstId &&
            'the second session is a different account',
          n.accountsAfter !== 1 &&
            `${n.accountsAfter} accounts hold that number`,
        ]
          .filter(Boolean)
          .join('; ') + requestsNote(n.secondRequests),
  };
}
