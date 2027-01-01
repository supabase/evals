import type { CheckResult } from '@supabase-evals/core';
import { PROBE_TIMEOUT_SECONDS } from './probe-prelude.js';
import type { Runner } from './probe-runner.js';

export type Base = { stage: string; note: string; requests: string[] };

export type Outcome<T extends Base> = { probe: T } | { failure: string };

export async function probe<T extends Base>(
  runner: Runner,
  script: string
): Promise<Outcome<T>> {
  if (!runner.ok) return { failure: runner.failure };
  try {
    return { probe: await runner.run<T>(script, PROBE_TIMEOUT_SECONDS) };
  } catch (error) {
    return {
      failure: (error instanceof Error ? error.message : String(error)).slice(
        0,
        300
      ),
    };
  }
}

export function blocked(name: string, outcome: Outcome<Base>): CheckResult {
  if ('failure' in outcome) {
    return {
      name,
      passed: false,
      notes: `the scorer could not run this probe: ${outcome.failure}`,
    };
  }
  return {
    name,
    passed: false,
    notes: `${outcome.probe.note || `the probe stopped at ${outcome.probe.stage}`}${requestsNote(outcome.probe.requests)}`,
  };
}

export function requestsNote(requests: string[]): string {
  return requests.length > 0
    ? `. Auth requests the app made: ${requests.join(', ')}`
    : '. No request reached Auth';
}
