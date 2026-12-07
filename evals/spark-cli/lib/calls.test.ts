import type { CliCallEntry } from '@supabase-evals/core';
import { describe, expect, it } from 'vitest';
import { checkHarnessCallsInArmForm, ranArmCommand } from './calls.js';

const entry = (
  caller: 'agent' | 'harness',
  argv: string[],
  exit = 0
): CliCallEntry => ({
  argv,
  exit,
  ts: '2026-12-07T00:00:00Z',
  caller,
  cwd: '/workspace',
  armId: 'ns-proxy',
  env: {},
  stderrTail: '',
});

const ctx = (cliCalls: CliCallEntry[], arm = 'ns-proxy') => ({
  arm: { id: arm },
  cliCalls,
  toolCalls: [],
});

describe('call checks', () => {
  it('counts the proxied root form in ns-proxy and not in ns-full', () => {
    const calls = [entry('agent', ['db', 'query', 'select 1'])];
    expect(ranArmCommand(ctx(calls), 'db query')).toBe(true);
    expect(ranArmCommand(ctx(calls, 'ns-full'), 'db query')).toBe(false);
  });

  it('needs exit 0 for succeeded and ignores harness calls and --help', () => {
    expect(
      ranArmCommand(ctx([entry('agent', ['spark', 'start'], 1)]), 'start', {
        succeeded: true,
      })
    ).toBe(false);
    expect(
      ranArmCommand(ctx([entry('harness', ['spark', 'start'])]), 'start')
    ).toBe(false);
    expect(
      ranArmCommand(
        ctx([entry('agent', ['spark', 'start', '--help'])]),
        'start'
      )
    ).toBe(false);
  });

  it('flags a harness call outside the arm form', () => {
    const good = [
      entry('harness', ['spark', 'start']),
      entry('harness', ['spark', 'status', '-o', 'json']),
    ];
    expect(checkHarnessCallsInArmForm(ctx(good, 'ns-full')).passed).toBe(true);
    const bad = [...good, entry('harness', ['status', '-o', 'json'])];
    const check = checkHarnessCallsInArmForm(ctx(bad, 'ns-full'));
    expect(check.passed).toBe(false);
    expect(check.notes).toContain('status -o json');
    expect(checkHarnessCallsInArmForm(ctx([], 'ns-full')).passed).toBe(false);
  });
});
