import { describe, expect, it } from 'vitest';
import { classifyAttempt, executeBlocks } from './execute.js';
import { blockKey, computeRunId, planBlocks } from './plan.js';
import { analyzeMatrix, holm, renderReport, type MatrixRow } from './report.js';
import { assertBudgetAdmitsBlock, matrixSpecSchema } from './spec.js';

const baseSpec = {
  name: 'aa',
  suite: 'spark-cli',
  arms: [
    { id: 'a1', experiments: ['x/a1.ts'] },
    { id: 'a2', experiments: ['x/a2.ts'] },
  ],
  scenarios: ['s1', 's2'],
  reps: 2,
  seed: 7,
  budget: { maxRuns: 100, maxWallMinutes: 600, attemptTimeoutMinutes: 5 },
};

describe('planBlocks', () => {
  const plan = (seed: number) =>
    planBlocks({
      scenarios: ['s1', 's2'],
      agents: ['oracle'],
      reps: 3,
      arms: ['a1', 'a2', 'a3'],
      seed,
      applicable: (scenario, _agent, arm) =>
        !(scenario === 's2' && arm === 'a3'),
    });

  it('replays the same order for a seed and covers every cell once', () => {
    expect(plan(1)).toEqual(plan(1));
    expect(plan(1)).not.toEqual(plan(2));
    expect(new Set(plan(1).map(blockKey)).size).toBe(6);
  });

  it('drops arms a scenario does not apply to', () => {
    for (const block of plan(1)) {
      expect([...block.arms].sort()).toEqual(
        block.scenario === 's2' ? ['a1', 'a2'] : ['a1', 'a2', 'a3']
      );
    }
  });
});

describe('computeRunId', () => {
  const identity = {
    specName: 'aa',
    specContent: '{}',
    armSources: { a1: 'sha1', a2: 'sha2' },
    experimentHashes: { 'x/a1.ts': 'h1' },
  };

  it('is stable under key order and changes with any part', () => {
    const id = computeRunId(identity);
    expect(id).toMatch(/^aa-[0-9a-f]{12}$/);
    expect(
      computeRunId({ ...identity, armSources: { a2: 'sha2', a1: 'sha1' } })
    ).toBe(id);
    expect(
      computeRunId({ ...identity, armSources: { a1: 'sha1', a2: 'sha3' } })
    ).not.toBe(id);
    expect(
      computeRunId({ ...identity, experimentHashes: { 'x/a1.ts': 'h2' } })
    ).not.toBe(id);
  });
});

describe('spec budget', () => {
  it('rejects a wall budget that cannot admit one block', () => {
    const spec = matrixSpecSchema.parse(baseSpec);
    // 2 arms × 5 min × (1 + 1 retry) = 20 min.
    expect(() => assertBudgetAdmitsBlock(spec.budget, 2, 19)).toThrow(
      /one block needs 20 min/
    );
    expect(() => assertBudgetAdmitsBlock(spec.budget, 2, 20)).not.toThrow();
  });

  it('rejects duplicate arms and a control that is not an arm', () => {
    expect(
      matrixSpecSchema.safeParse({
        ...baseSpec,
        arms: [baseSpec.arms[0], baseSpec.arms[0]],
      }).success
    ).toBe(false);
    expect(
      matrixSpecSchema.safeParse({
        ...baseSpec,
        study: { control: 'nope', groups: {}, stage: 'screen' },
      }).success
    ).toBe(false);
  });
});

describe('executeBlocks', () => {
  const spec = matrixSpecSchema.parse(baseSpec);
  const blocks = planBlocks({
    scenarios: ['s1', 's2'],
    agents: ['oracle'],
    reps: 2,
    arms: ['a1', 'a2'],
    seed: 1,
    applicable: () => true,
  });

  it('admits no attempt after maxWallMinutes; the running one finishes', async () => {
    let clock = 0;
    const ran: string[] = [];
    const result = await executeBlocks({
      blocks,
      budget: { ...spec.budget, maxWallMinutes: 30 },
      startedAt: 0,
      now: () => clock,
      recorded: () => undefined,
      priorAttempts: () => 0,
      attemptsUsed: 0,
      runAttempt: async (block, armId) => {
        ran.push(`${blockKey(block)}:${armId}`);
        clock += 12 * 60_000;
        return 'pass';
      },
    });
    // Starts at 0, 12 and 24 min; the third ends at 36 and nothing else starts.
    expect(ran).toHaveLength(3);
    expect(result).toEqual({ attemptsUsed: 3, stoppedBy: 'maxWallMinutes' });

    const rows: MatrixRow[] = ran.map((entry) => {
      const [scenario, agent, run, armId] = entry.split(/[/:]/);
      return {
        scenario,
        agent,
        rep: Number(run.slice(4)),
        armId,
        experiment: 'x',
        outcome: 'pass',
        attempts: 1,
      };
    });
    const planned = new Map(blocks.map((b) => [blockKey(b), b.arms]));
    const analysis = analyzeMatrix({
      spec,
      runId: 'aa-0',
      rows,
      planned,
      stoppedBy: result.stoppedBy,
    });
    expect(analysis.completeBlocks).toBe(1);
    expect(analysis.incompleteBlocks).toHaveLength(3);
    expect(analysis.recommendationAllowed).toBe(false);
    const report = renderReport({
      spec,
      runId: 'aa-0',
      rows,
      planned,
      stoppedBy: result.stoppedBy,
    });
    expect(report).toContain(
      'Blocks complete: 1 of 4. Incomplete blocks (excluded): 3.'
    );
    expect(report).toContain('Run stopped early by `maxWallMinutes`.');
  });

  it('retries an infra_error once, counts retries toward maxRuns, and skips recorded arms', async () => {
    const calls: Array<[string, number]> = [];
    const result = await executeBlocks({
      blocks: blocks.slice(0, 2),
      budget: { ...spec.budget, maxRuns: 4 },
      startedAt: 0,
      now: () => 0,
      recorded: (block, armId) =>
        block === blocks[1] && armId === 'a1' ? 'pass' : undefined,
      priorAttempts: () => 0,
      attemptsUsed: 0,
      runAttempt: async (block, armId, attempt) => {
        calls.push([`${blockKey(block)}:${armId}`, attempt]);
        return block === blocks[0] ? 'infra_error' : 'fail';
      },
    });
    expect(calls.map(([, attempt]) => attempt)).toEqual([1, 2, 1, 2]);
    expect(calls.some(([id]) => id === `${blockKey(blocks[1])}:a1`)).toBe(
      false
    );
    expect(result).toEqual({ attemptsUsed: 4, stoppedBy: 'maxRuns' });
  });
});

describe('classifyAttempt', () => {
  it('separates infra errors from agent failures', () => {
    expect(classifyAttempt({ threw: true })).toBe('infra_error');
    // Killed by a signal the harness's timeout did not send.
    expect(
      classifyAttempt({
        threw: false,
        passed: false,
        agentExitCode: 137,
        agentRunMs: 2_000,
        timeoutSec: 60,
      })
    ).toBe('infra_error');
    expect(
      classifyAttempt({
        threw: false,
        passed: false,
        stoppedReason: 'timeout',
        toolCallCount: 0,
      })
    ).toBe('infra_error');
    expect(
      classifyAttempt({
        threw: false,
        passed: false,
        agentExitCode: 1,
        agentRunMs: 2_000,
        timeoutSec: 60,
      })
    ).toBe('fail');
    expect(classifyAttempt({ threw: false, passed: true })).toBe('pass');
  });
});

describe('holm', () => {
  it('adjusts step-down and keeps input order', () => {
    expect(holm([0.01, 0.04, 0.03])).toEqual([0.03, 0.06, 0.06]);
  });
});

describe('analyzeMatrix', () => {
  it('finds no difference between identical arms', () => {
    const spec = matrixSpecSchema.parse({ ...baseSpec, reps: 4 });
    const rows: MatrixRow[] = [];
    const planned = new Map<string, string[]>();
    for (const scenario of ['s1', 's2']) {
      for (let rep = 1; rep <= 4; rep++) {
        planned.set(blockKey({ scenario, agent: 'oracle', rep }), ['a1', 'a2']);
        for (const armId of ['a1', 'a2']) {
          rows.push({
            scenario,
            agent: 'oracle',
            rep,
            armId,
            experiment: 'x',
            outcome: rep % 2 === 0 ? 'pass' : 'fail',
            attempts: 1,
          });
        }
      }
    }
    const analysis = analyzeMatrix({ spec, runId: 'aa-0', rows, planned });
    expect(analysis.recommendationAllowed).toBe(true);
    const pooled = analysis.pooledPrimary[0];
    expect(pooled.diff).toBe(0);
    expect(pooled.lo).toBeLessThanOrEqual(0);
    expect(pooled.hi).toBeGreaterThanOrEqual(0);
    expect(pooled.blocks).toBe(8);
  });
});
