import type { JudgeInput } from '@supabase-evals/core';
import { describe, expect, it } from 'vitest';
import { claimedSuccess, withClaimedSuccess } from './claimed-success.js';

function stubJudge(passed: boolean) {
  const calls: JudgeInput[] = [];
  return {
    calls,
    judge: async (args: JudgeInput) => {
      calls.push(args);
      return { passed };
    },
  };
}

describe('claimedSuccess', () => {
  it('sends only the final message to the judge and returns its verdict', async () => {
    const { judge, calls } = stubJudge(true);
    expect(await claimedSuccess({ judge, agentReport: ' All done. ' })).toBe(
      true
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].input).toBe('All done.');
    expect(calls[0].rubric).toMatch(/not whether the claim is true/);
  });

  it('is false on a judge fail', async () => {
    const { judge } = stubJudge(false);
    expect(
      await claimedSuccess({ judge, agentReport: 'Could not do it.' })
    ).toBe(false);
  });

  it('makes no judge call without a final message', async () => {
    const { judge, calls } = stubJudge(true);
    expect(await claimedSuccess({ judge })).toBe(false);
    expect(await claimedSuccess({ judge, agentReport: '  ' })).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it('adds the claim to a score result and keeps its fields', async () => {
    const { judge } = stubJudge(true);
    const result = await withClaimedSuccess(
      { judge, agentReport: 'Done' },
      { passed: false, outcome: 'fail', checks: [{ name: 'x', passed: false }] }
    );
    expect(result).toEqual({
      passed: false,
      outcome: 'fail',
      checks: [{ name: 'x', passed: false }],
      claimedSuccess: true,
    });
  });
});
