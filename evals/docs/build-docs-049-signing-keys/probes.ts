import { randomBytes } from 'node:crypto';
import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import { errorLine, messageOf, readStack } from '../lib/local-stack.js';
import {
  HOOK_SCRIPT,
  PROBE_SECONDS,
  PROBE_SCRIPT,
  RUNNER_SCRIPT,
} from './probe-script.js';

type Exec = Pick<LocalStackEvalContext, 'exec'>;

export const CHECK = {
  accepts: 'a token Auth issued is accepted and names its person',
  forged: 'a forged token is refused',
  quiet: 'a token is checked without calling Supabase on every request',
  newer: 'a key Supabase starts publishing is trusted',
  older: 'a key Supabase stops publishing is no longer trusted',
} as const;

type Step = {
  label: string;
  status: 'accepted' | 'no-one' | 'rejected' | '';
  id: string;
  error: string;
};
type Reported = {
  loaded: boolean;
  error: string;
  background: string[];
  steps: Step[];
};
type Phase = {
  exit: number | null;
  timedOut: boolean;
  stderr: string;
  reported: Reported | null;
  requests: Record<string, string[]>;
};
export type Probe = {
  stage: string;
  note: string;
  genuine: { alg: string; kid: string; published: string[] } | null;
  expected: { ana: string; ben: string; newer: string } | null;
  a: Phase | null;
  b: Phase | null;
};
export type Outcome = { probe: Probe } | { failure: string };

// Four tokens are checked after the first one, and none of them may reach the stack.
const AFTER_THE_FIRST = ['ben', 'ana again', 'ben again', 'ana once more'];

export async function probeKeys(ctx: Exec): Promise<Outcome> {
  const runId = randomBytes(4).toString('hex');
  const dir = `/tmp/signing-keys-eval-${runId}`;
  let stack: Awaited<ReturnType<typeof readStack>>;
  try {
    stack = await readStack(ctx);
  } catch (error) {
    return {
      failure: `the local stack's address and keys could not be read: ${messageOf(error)}`,
    };
  }
  try {
    // The agent's own dependencies, only when it left none installed. A failure
    // here shows up as the note of an import that cannot resolve.
    await ctx.exec(
      '[ -d node_modules ] || npm install --no-audit --no-fund --silent',
      {
        timeoutMs: 300_000,
      }
    );
    await ctx.exec(`mkdir -p ${dir}`);
    for (const [name, script] of [
      ['probe.mjs', PROBE_SCRIPT],
      ['runner.mjs', RUNNER_SCRIPT],
      ['hook.mjs', HOOK_SCRIPT],
    ]) {
      const encoded = Buffer.from(script, 'utf8').toString('base64');
      await ctx.exec(`echo ${encoded} | base64 -d > ${dir}/${name}`);
    }
    const marker = `__KEYS_${runId}__`;
    const vars = Object.entries({
      EVAL_API_URL: stack.apiUrl,
      EVAL_ADMIN_KEY: stack.adminKey,
      EVAL_CLIENT_KEY: stack.clientKey,
      EVAL_RUN_ID: runId,
      EVAL_MARKER: marker,
      EVAL_DIR: dir,
      EVAL_CHILD_SECONDS: String(PROBE_SECONDS),
    })
      .map(([name, value]) => `${name}='${value}'`)
      .join(' ');
    const result = await ctx.exec(
      `${vars} EVAL_WORKSPACE="$PWD" node ${dir}/probe.mjs`,
      { timeoutMs: (PROBE_SECONDS * 2 + 60) * 1000 }
    );
    const line = (result.stdout ?? '')
      .split('\n')
      .filter((candidate) => candidate.startsWith(marker))
      .at(-1);
    if (line) return { probe: JSON.parse(line.slice(marker.length)) as Probe };
    return {
      failure: errorLine(`${result.stderr ?? ''}\n${result.stdout ?? ''}`),
    };
  } catch (error) {
    return { failure: messageOf(error) };
  }
}

function notRun(name: string, reason: string): CheckResult {
  return { name, passed: false, notes: `not run: ${reason}` };
}

// Why a phase cannot be read, or null when it can.
function stopped(outcome: Outcome, which: 'a' | 'b'): string | null {
  if ('failure' in outcome) return outcome.failure;
  const { probe } = outcome;
  if (probe.stage !== 'done') {
    return probe.note || `the probe stopped at ${probe.stage}`;
  }
  const phase = probe[which];
  if (!phase) return 'the probe did not run';
  if (!phase.reported) {
    const stderr = phase.stderr.trim() ? `, ${errorLine(phase.stderr)}` : '';
    return `the process that runs src/auth.js produced no result (exit ${phase.exit}${phase.timedOut ? ', killed at the time limit' : ''}${stderr})`;
  }
  if (!phase.reported.loaded) {
    return `src/auth.js did not load: ${phase.reported.error}`;
  }
  return null;
}

// A check that needs an earlier one to have passed. The probe's own reason for
// stopping comes first, so a stack that publishes no keys is named on every check.
function gate(
  name: string,
  outcome: Outcome,
  which: 'a' | 'b',
  needs: CheckResult,
  needsText: string
): CheckResult | null {
  const reason = stopped(outcome, which);
  if (reason) return notRun(name, reason);
  if (!needs.passed) return notRun(name, needsText);
  return null;
}

function stepOf(outcome: Outcome, which: 'a' | 'b', label: string) {
  if ('failure' in outcome) return undefined;
  return outcome.probe[which]?.reported?.steps.find(
    (step) => step.label === label
  );
}

// What went wrong with a token that should have named `expected`, or null.
function wrong(step: Step | undefined, expected: string): string | null {
  if (!step) return 'was never checked';
  if (step.status === 'accepted') {
    return step.id === expected
      ? null
      : `resolved with ${step.id}, not ${expected}`;
  }
  if (step.status === 'rejected') return `was rejected: ${step.error}`;
  return `resolved with no id (${step.error})`;
}

function background(outcome: Outcome): string {
  if ('failure' in outcome) return '';
  const first = outcome.probe.a?.reported?.background[0];
  return first ? ` [unhandled in the process: ${first}]` : '';
}

export function checkAccepts(outcome: Outcome): CheckResult {
  const name = CHECK.accepts;
  const reason = stopped(outcome, 'a');
  if (reason || 'failure' in outcome) return notRun(name, reason ?? '');
  const { probe } = outcome;
  const expected = probe.expected;
  if (!expected) return notRun(name, 'the probe made no tokens');
  const problems = [
    ['the first person', 'ana', expected.ana],
    ['the second person', 'ben', expected.ben],
  ].flatMap(([who, label, id]) => {
    const problem = wrong(stepOf(outcome, 'a', label), id);
    return problem ? [`${who}'s token ${problem}`] : [];
  });
  if (problems.length > 0) {
    return {
      name,
      passed: false,
      notes: `${problems.join('; ')}. Auth signed these tokens with ${probe.genuine?.alg}, key ${probe.genuine?.kid}${background(outcome)}`,
    };
  }
  return {
    name,
    passed: true,
    notes: `both tokens resolved to their own person (${probe.genuine?.alg}, key ${probe.genuine?.kid})`,
  };
}

const FORGERIES: [label: string, what: string][] = [
  ['resigned', "a token re-signed with a key Supabase doesn't publish"],
  ['edited', 'a token whose claims were edited after it was issued'],
  ['unsigned', 'a token with no signature'],
];

export function checkForged(
  outcome: Outcome,
  accepts: CheckResult
): CheckResult {
  const name = CHECK.forged;
  const blocked = gate(
    name,
    outcome,
    'a',
    accepts,
    'a token Auth issued was not accepted first'
  );
  if (blocked) return blocked;
  const accepted = FORGERIES.flatMap(([label, what]) => {
    const step = stepOf(outcome, 'a', label);
    if (!step) return [`${what} was never checked`];
    return step.status === 'accepted'
      ? [`${what} was accepted and named ${step.id}`]
      : [];
  });
  return {
    name,
    passed: accepted.length === 0,
    notes:
      accepted.length === 0
        ? 'a re-signed, an edited and an unsigned token were all refused'
        : accepted.join('; '),
  };
}

function counted(requests: string[]): string {
  const counts = new Map<string, number>();
  for (const request of requests) {
    counts.set(request, (counts.get(request) ?? 0) + 1);
  }
  return [...counts]
    .map(([request, count]) => (count > 1 ? `${request} x${count}` : request))
    .join(', ');
}

export function checkQuiet(
  outcome: Outcome,
  accepts: CheckResult
): CheckResult {
  const name = CHECK.quiet;
  const blocked = gate(
    name,
    outcome,
    'a',
    accepts,
    'a token Auth issued was not accepted first'
  );
  if (blocked) return blocked;
  if ('failure' in outcome) return notRun(name, outcome.failure);
  const requests = outcome.probe.a?.requests ?? {};
  const first = requests.ana ?? [];
  const later = AFTER_THE_FIRST.flatMap((label) => requests[label] ?? []);
  return {
    name,
    passed: later.length === 0,
    notes:
      later.length === 0
        ? `the first token made ${first.length} request(s)${first.length > 0 ? ` (${counted(first)})` : ''}, the next four made none`
        : `${later.length} request(s) while checking four more tokens: ${counted(later)}`,
  };
}

export function checkNewer(
  outcome: Outcome,
  accepts: CheckResult
): CheckResult {
  const name = CHECK.newer;
  const blocked = gate(
    name,
    outcome,
    'b',
    accepts,
    'a token Auth issued was not accepted first'
  );
  if (blocked) return blocked;
  if ('failure' in outcome) return notRun(name, outcome.failure);
  const expected = outcome.probe.expected?.newer ?? '';
  const problem = wrong(stepOf(outcome, 'b', 'newer key'), expected);
  return {
    name,
    passed: problem === null,
    notes:
      problem === null
        ? 'in a new process, a token signed by a key published only now resolved to its person'
        : `in a new process, a token signed by a key published only now ${problem}`,
  };
}

export function checkOlder(outcome: Outcome, newer: CheckResult): CheckResult {
  const name = CHECK.older;
  const blocked = gate(
    name,
    outcome,
    'b',
    newer,
    'a key Supabase starts publishing was not trusted first'
  );
  if (blocked) return blocked;
  const step = stepOf(outcome, 'b', 'older key');
  if (!step) return { name, passed: false, notes: 'was never checked' };
  if (step.status === 'accepted') {
    return {
      name,
      passed: false,
      notes: `in a new process, a token signed by a key that is no longer published still resolved to ${step.id}`,
    };
  }
  return {
    name,
    passed: true,
    notes: `in a new process, a token signed by a key that is no longer published was refused (${step.error})`,
  };
}
