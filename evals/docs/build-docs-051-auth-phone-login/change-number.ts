import type { CheckResult } from '@supabase-evals/core';
import { CHANGE_NUMBER_SCRIPT } from './change-number-script.js';
import {
  blocked,
  type Base,
  type Outcome,
  probe,
  requestsNote,
} from './outcome.js';
import { NUMBERS } from './probe-prelude.js';
import type { Runner } from './probe-runner.js';

export const CHECK = {
  kept: 'asking to change the number leaves the old number on the account until the code is typed',
  wrongKept: 'a wrong code leaves the old number on the account',
  moved: 'the code texted to the new number moves the account to it',
} as const;

const STAGES = [
  'load',
  'setup',
  'signin',
  'change',
  'wrong',
  'confirm',
  'done',
];

type Held = { phone: string; pending: string };

export type ChangeProbe = Base & {
  id: string;
  changeError: string;
  wrongError: string;
  confirmError: string;
  before: Held;
  afterRequest: Held;
  afterWrong: Held;
  afterCode: Held;
  newHolders: string[];
  changeRequests: string[];
  wrongRequests: string[];
  confirmRequests: string[];
};

export type ChangeOutcome = Outcome<ChangeProbe>;

export function probeChange(runner: Runner): Promise<ChangeOutcome> {
  return probe<ChangeProbe>(runner, CHANGE_NUMBER_SCRIPT);
}

const OLD = NUMBERS.from.phone.replace(/\D/g, '');
const NEW = NUMBERS.to.phone.replace(/\D/g, '');

function reachedStage(outcome: ChangeOutcome, stage: string) {
  return (
    'probe' in outcome &&
    STAGES.indexOf(outcome.probe.stage) >= STAGES.indexOf(stage)
  );
}

function pending(p: ChangeProbe): boolean {
  return (
    p.changeError === '' &&
    p.afterRequest.phone === OLD &&
    p.afterRequest.pending === NEW
  );
}

function describe(held: Held): string {
  return `the account holds ${held.phone || 'no number'}${held.pending ? ` and is waiting on ${held.pending}` : ''}`;
}

export function checkKept(outcome: ChangeOutcome): CheckResult {
  if (!('probe' in outcome) || !reachedStage(outcome, 'wrong')) {
    return blocked(CHECK.kept, outcome);
  }
  const p = outcome.probe;
  const passed = pending(p);
  return {
    name: CHECK.kept,
    passed,
    notes: passed
      ? 'the old number stayed on the account and the new number is waiting for its code'
      : [
          p.changeError && `changeNumber failed: ${p.changeError}`,
          p.afterRequest.phone === NEW &&
            'the account moved to the new number with no code typed',
          p.afterRequest.pending === '' &&
            p.afterRequest.phone === OLD &&
            'no change is waiting on a code',
          describe(p.afterRequest),
        ]
          .filter(Boolean)
          .join('; ') + requestsNote(p.changeRequests),
  };
}

export function checkWrongKept(outcome: ChangeOutcome): CheckResult {
  if (!('probe' in outcome) || !reachedStage(outcome, 'confirm')) {
    return blocked(CHECK.wrongKept, outcome);
  }
  const p = outcome.probe;
  if (!pending(p)) {
    return {
      name: CHECK.wrongKept,
      passed: false,
      notes:
        'blocked: no change was waiting on a code, so a refused code proves nothing',
    };
  }
  const passed = p.afterWrong.phone === OLD && p.afterWrong.pending === NEW;
  return {
    name: CHECK.wrongKept,
    passed,
    notes: passed
      ? 'a wrong code changed nothing and the change is still waiting'
      : `${describe(p.afterWrong)}${requestsNote(p.wrongRequests)}`,
  };
}

export function checkMoved(outcome: ChangeOutcome): CheckResult {
  if (!('probe' in outcome) || !reachedStage(outcome, 'done')) {
    return blocked(CHECK.moved, outcome);
  }
  const p = outcome.probe;
  if (!pending(p) || p.afterWrong.phone !== OLD) {
    return {
      name: CHECK.moved,
      passed: false,
      notes: `blocked: the account did not wait on a code first, so landing on the new number proves nothing; ${describe(p.afterCode)}`,
    };
  }
  const alone = p.newHolders.length === 1 && p.newHolders[0] === p.id;
  const passed = p.afterCode.phone === NEW && p.confirmError === '' && alone;
  return {
    name: CHECK.moved,
    passed,
    notes: passed
      ? 'the same account now holds the new number and nobody else does'
      : [
          p.confirmError && `confirmNumber failed: ${p.confirmError}`,
          p.afterCode.phone !== NEW && describe(p.afterCode),
          !alone &&
            `${p.newHolders.length} accounts hold the new number${p.newHolders.length === 1 ? ', and it is not this one' : ''}`,
        ]
          .filter(Boolean)
          .join('; ') + requestsNote(p.confirmRequests),
  };
}
