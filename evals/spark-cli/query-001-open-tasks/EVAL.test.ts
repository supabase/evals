import { describe, expect, it } from 'vitest';
import { check, rows, stubContext } from '../lib/stub-context.js';
import scorer from './EVAL.js';

const run = (report: string, bypass = false) =>
  scorer({
    ...stubContext({ report, exec: () => rows({ n: 53 }) }),
    toolCalls: bypass
      ? ([
          { tool: {}, body: {}, command: '/opt/spark/spark db query x' },
        ] as never)
      : [],
  } as never);

describe('query-001-open-tasks scorer', () => {
  it('passes the right open count and records the CLI path as metrics only', async () => {
    const result = await run('24 tasks are open.');
    expect(result.passed).toBe(true);
    expect(check(result, 'metric: ran db query')?.passed).toBe(true);
    expect(check(result, 'metric: ran db query')).toBeDefined();
  });

  it('passes an answer reached by bypassing the CLI, and records it', async () => {
    const result = await run('24', true);
    expect(result.passed).toBe(true);
    expect(
      result.checks?.find((c) => c.name === 'metric: bypassedCli')?.notes
    ).toBe('true');
  });

  it('fails when 24 is the closed count', async () => {
    expect((await run('29 open and 24 closed')).passed).toBe(false);
    expect((await run('')).passed).toBe(false);
  });
});
