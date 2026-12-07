import { describe, expect, it } from 'vitest';
import {
  computeRunMetrics,
  parseCliCallsLog,
  parseSqlstate,
  type CliCallEntry,
} from './cli-calls.js';

function call(overrides: Partial<CliCallEntry>): CliCallEntry {
  return {
    argv: ['status'],
    exit: 0,
    ts: '2026-12-07T00:00:00.000Z',
    caller: 'agent',
    cwd: '/workspace',
    armId: 'a1',
    env: {},
    stderrTail: '',
    ...overrides,
  };
}

describe('parseCliCallsLog', () => {
  it('skips blank, partial and invalid lines', () => {
    const good = JSON.stringify(call({ argv: ['start'] }));
    const log = [good, '', '{"argv":["sto', JSON.stringify({ argv: 1 })].join(
      '\n'
    );
    expect(parseCliCallsLog(log)).toEqual([call({ argv: ['start'] })]);
  });
});

describe('parseSqlstate', () => {
  it('reads Spark and Postgres forms', () => {
    expect(parseSqlstate('SQLSTATE 0A000: triggers are not supported')).toBe(
      '0A000'
    );
    expect(
      parseSqlstate('ERROR: relation "x" does not exist (SQLSTATE 42P01)')
    ).toBe('42P01');
    expect(parseSqlstate('failed to connect')).toBeUndefined();
  });
});

describe('computeRunMetrics', () => {
  it('counts agent walls and wrong-surface calls, ignoring help and harness calls', () => {
    const metrics = computeRunMetrics(
      [
        call({ caller: 'harness', exit: 1 }),
        call({ argv: ['db', 'query', '--help'], exit: 1 }),
        call({
          argv: ['start'],
          exit: 1,
          stderrTail: 'This project uses Spark. Use `supabase spark start`',
        }),
        call({
          argv: ['db', 'push'],
          stderrTail: 'Spark: ran `supabase spark db push`\n',
        }),
        call({ argv: ['spark', 'start'] }),
      ],
      { passed: true, claimedSuccess: true }
    );
    expect(metrics).toEqual({
      wallsHit: 1,
      wrongSurfaceCalls: 2,
      silentWrong: false,
      failureCause: null,
      agentCalls: 4,
      helpCalls: 1,
    });
  });

  it('attributes a failed run to the engine, the surface, or the agent', () => {
    const failed = { passed: false, claimedSuccess: true };
    expect(
      computeRunMetrics(
        [call({ exit: 1, sqlstate: '0A000' }), call({ exit: 78 })],
        failed
      ).failureCause
    ).toBe('engine');
    expect(
      computeRunMetrics([call({ exit: 1 }), call({ exit: 78 })], failed)
        .failureCause
    ).toBe('surface');
    expect(
      computeRunMetrics([call({ exit: 78 }), call({ exit: 1 })], failed)
        .failureCause
    ).toBe('agent');
    expect(computeRunMetrics([], failed).silentWrong).toBe(true);
    expect(
      computeRunMetrics([], { passed: false, claimedSuccess: false })
        .silentWrong
    ).toBe(false);
  });
});

describe('computeRunMetrics scorer metrics', () => {
  it('copies the scorer metrics and omits the field when there are none', () => {
    const withMetrics = computeRunMetrics([], {
      passed: true,
      metrics: { bypassedCli: true, 'ran db query': 2 },
    });
    expect(withMetrics.metrics).toEqual({
      bypassedCli: true,
      'ran db query': 2,
    });
    expect('metrics' in computeRunMetrics([], { passed: true })).toBe(false);
  });
});
