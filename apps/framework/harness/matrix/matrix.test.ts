import { describe, expect, it } from 'vitest';
import {
  classifyAttempt,
  executeBlocks,
  withAttemptCap,
  type AttemptOutcome,
} from './execute.js';
import { blockKey, computeRunId, planBlocks, type Block } from './plan.js';
import {
  analyzeMatrix,
  holm,
  infraAttempts,
  renderReport,
  type MatrixRow,
} from './report.js';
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

  const run = (
    overrides: Partial<Parameters<typeof executeBlocks>[0]>,
    outcome: (block: Block, armId: string, attempt: number) => AttemptOutcome
  ) => {
    const calls: Array<[string, number]> = [];
    let clock = 0;
    const promise = executeBlocks({
      blocks,
      budget: spec.budget,
      startedAt: 0,
      now: () => clock,
      recorded: () => undefined,
      priorAttempts: () => 0,
      runAttempt: async (block, armId, attempt) => {
        calls.push([`${blockKey(block)}:${armId}`, attempt]);
        clock += 12 * 60_000;
        return outcome(block, armId, attempt);
      },
      ...overrides,
    });
    return { calls, promise };
  };

  it('admits a block only when every arm fits, and never stops mid-block', async () => {
    // Estimate 5 min per attempt, so a block needs 10 min. Each attempt takes 12.
    const { calls, promise } = run(
      { budget: { ...spec.budget, maxWallMinutes: 34 } },
      () => 'pass'
    );
    const result = await promise;
    // Block 1 starts at 0 (needs 10), block 2 at 24 (24 + 10 = 34 fits);
    // block 3 would start at 48 and does not.
    expect(calls).toHaveLength(4);
    expect(result).toEqual({ attemptsUsed: 4, stoppedBy: 'maxWallMinutes' });
    // Never a block with one arm run and the other dropped.
    const perBlock = new Map<string, number>();
    for (const [id] of calls) {
      const block = id.slice(0, id.lastIndexOf(':'));
      perBlock.set(block, (perBlock.get(block) ?? 0) + 1);
    }
    expect([...perBlock.values()]).toEqual([2, 2]);

    // With 33 minutes the second block (needs 10 at minute 24) is refused whole.
    const tight = run(
      { budget: { ...spec.budget, maxWallMinutes: 33 } },
      () => 'pass'
    );
    expect((await tight.promise).stoppedBy).toBe('maxWallMinutes');
    expect(tight.calls).toHaveLength(2);
  });

  it('reports a truncated run with numbers only, and no study verdict', () => {
    const study = matrixSpecSchema.parse({
      ...baseSpec,
      study: {
        control: 'a1',
        groups: { s1: 'workflow', s2: 'workflow' },
        stage: 'screen',
      },
    });
    const planned = new Map(blocks.map((b) => [blockKey(b), b.arms]));
    const rows: MatrixRow[] = blocks[0].arms.map((armId) => ({
      scenario: blocks[0].scenario,
      agent: 'oracle',
      rep: blocks[0].rep,
      armId,
      experiment: 'x',
      outcome: 'pass',
      attempts: 1,
    }));
    const report = renderReport({
      spec: study,
      runId: 'aa-0',
      rows,
      planned,
      stoppedBy: 'maxWallMinutes',
    });
    expect(report).toContain('Numbers only, no recommendation.');
    expect(report).not.toMatch(/Screen: to confirm/);
    expect(report).toContain('no arm advances');
  });

  it('counts planned attempts toward maxRuns, retries apart, and skips recorded arms', async () => {
    const first = blocks.slice(0, 2);
    const { calls, promise } = run(
      {
        blocks: first,
        // Two blocks of two arms are four planned attempts.
        budget: { ...spec.budget, maxRuns: 4, maxWallMinutes: 600 },
        recorded: (block, armId) =>
          block === first[1] && armId === 'a1' ? 'pass' : undefined,
      },
      (block) => (block === first[0] ? 'infra_error' : 'fail')
    );
    const result = await promise;
    // Block 1: both arms fail infra twice (1 try + 1 retry); block 2 runs only a2.
    expect(calls.map(([, attempt]) => attempt)).toEqual([1, 2, 1, 2, 1]);
    expect(calls.some(([id]) => id === `${blockKey(first[1])}:a1`)).toBe(false);
    expect(result).toEqual({ attemptsUsed: 5 });

    // Planned attempts alone stop a run.
    const capped = run(
      { budget: { ...spec.budget, maxRuns: 3, maxWallMinutes: 600 } },
      () => 'pass'
    );
    expect(await capped.promise).toEqual({
      attemptsUsed: 2,
      stoppedBy: 'maxRuns',
    });
  });

  it('resumes an arm whose earlier attempts were infra errors without recounting it', async () => {
    const { calls, promise } = run(
      {
        blocks: blocks.slice(0, 1),
        budget: { ...spec.budget, maxRuns: 2, maxWallMinutes: 600 },
        priorAttempts: (_block, armId) => (armId === 'a1' ? 1 : 0),
      },
      () => 'pass'
    );
    await promise;
    expect(calls.map(([id, n]) => `${id.split(':')[1]}#${n}`).sort()).toEqual([
      'a1#2',
      'a2#1',
    ]);
  });
});

describe('withAttemptCap', () => {
  it('returns the value of work that beats the cap', async () => {
    expect(await withAttemptCap(Promise.resolve(7), 1_000)).toEqual({
      capped: false,
      value: 7,
    });
  });

  it('caps slow work and lets the caller wait for it to settle', async () => {
    let finish!: () => void;
    const work = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const result = await withAttemptCap(work, 20);
    expect(result.capped).toBe(true);
    if (!result.capped) return;
    let settled = false;
    void result.settled.then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(settled).toBe(false);
    finish();
    await result.settled;
    expect(settled).toBe(true);
  });

  it('swallows a late rejection of capped work', async () => {
    const work = new Promise<void>((_, reject) =>
      setTimeout(() => reject(new Error('late')), 30)
    );
    const result = await withAttemptCap(work, 5);
    expect(result.capped).toBe(true);
    if (result.capped) await expect(result.settled).resolves.toBeUndefined();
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
    // Died with an internal error before its first tool call.
    for (const stoppedReason of ['error', 'error_exit_1']) {
      expect(
        classifyAttempt({
          threw: false,
          passed: false,
          stoppedReason,
          agentExitCode: 1,
          toolCallCount: 0,
          agentRunMs: 2_000,
          timeoutSec: 60,
        })
      ).toBe('infra_error');
    }
    // The same exit after the agent worked is its own failure.
    expect(
      classifyAttempt({
        threw: false,
        passed: false,
        stoppedReason: 'error_exit_1',
        agentExitCode: 1,
        toolCallCount: 3,
        agentRunMs: 2_000,
        timeoutSec: 60,
      })
    ).toBe('fail');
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

describe('infra imbalance gate', () => {
  it('sees an infra error whose retry passed', () => {
    const spec = matrixSpecSchema.parse({ ...baseSpec, reps: 3 });
    const rows: MatrixRow[] = [];
    const planned = new Map<string, string[]>();
    for (let rep = 1; rep <= 3; rep++) {
      planned.set(blockKey({ scenario: 's1', agent: 'oracle', rep }), [
        'a1',
        'a2',
      ]);
      for (const armId of ['a1', 'a2']) {
        rows.push({
          scenario: 's1',
          agent: 'oracle',
          rep,
          armId,
          experiment: 'x',
          outcome: 'pass',
          // a1 lost one attempt to infra in every rep and recovered; a2 none.
          attempts: armId === 'a1' ? 2 : 1,
        });
      }
    }
    expect(infraAttempts(rows[0])).toBe(1);
    expect(infraAttempts(rows[1])).toBe(0);
    const only = matrixSpecSchema.parse({
      ...baseSpec,
      reps: 3,
      scenarios: ['s1'],
    });
    const analysis = analyzeMatrix({ spec: only, runId: 'x', rows, planned });
    expect(analysis.failingStrata).toEqual(['s1 × oracle']);
    expect(analysis.recommendationAllowed).toBe(false);
    expect(
      analysis.perArm.map((p) => [p.infraErrors, p.recoveredInfra])
    ).toEqual([
      [3, 3],
      [0, 0],
    ]);
    expect(spec.reps).toBe(3);
  });
});

describe('spend in the report', () => {
  it('totals tokens and agent-reported cost, and never invents a price', () => {
    const spec = matrixSpecSchema.parse(baseSpec);
    const row = (
      armId: string,
      agent: string,
      costUsd?: number
    ): MatrixRow => ({
      scenario: 's1',
      agent,
      rep: 1,
      armId,
      experiment: 'x',
      outcome: 'pass',
      attempts: 1,
      usage: { input: 1000, cacheRead: 600, cacheWrite: 100, output: 50 },
      ...(costUsd === undefined ? {} : { costUsd }),
    });
    const rows = [
      row('a1', 'claude-code', 0.25),
      row('a2', 'claude-code', 0.75),
      row('a1', 'codex'),
      row('a2', 'codex'),
    ];
    const planned = new Map([
      [
        blockKey({ scenario: 's1', agent: 'claude-code', rep: 1 }),
        ['a1', 'a2'],
      ],
      [blockKey({ scenario: 's1', agent: 'codex', rep: 1 }), ['a1', 'a2']],
    ]);
    const analysis = analyzeMatrix({ spec, runId: 'x', rows, planned });
    const a1All = analysis.spend.find(
      (s) => s.arm === 'a1' && s.scope === 'all'
    )!;
    expect(a1All).toMatchObject({
      runs: 2,
      input: 2000,
      cacheRead: 1200,
      cacheWrite: 200,
      output: 100,
      pricedRuns: 1,
      costUsd: 0.25,
    });
    const report = renderReport({ spec, runId: 'x', rows, planned });
    expect(report).toContain('## Tokens and cost per arm');
    expect(report).toMatch(
      /\| a1 \| claude-code \| 1 \| 1,000 \| 600 \| 100 \| 50 \| 1,000 \| 50 \| 0\.2500 \| 0\.2500 \|/
    );
    // Codex reports no cost: n/a, not a computed figure.
    expect(report).toMatch(
      /\| a1 \| codex \| 1 \| 1,000 \| 600 \| 100 \| 50 \| 1,000 \| 50 \| n\/a \| n\/a \|/
    );
  });
});

describe('scorer metrics in the report', () => {
  it('shows a boolean metric as a rate and a number as a mean, per arm', () => {
    const spec = matrixSpecSchema.parse(baseSpec);
    const metrics = (extra: Record<string, number | boolean | string>) => ({
      wallsHit: 0,
      wrongSurfaceCalls: 0,
      silentWrong: false,
      failureCause: null,
      agentCalls: 0,
      helpCalls: 0,
      metrics: extra,
    });
    const rows: MatrixRow[] = [];
    const planned = new Map<string, string[]>();
    for (let rep = 1; rep <= 2; rep++) {
      planned.set(blockKey({ scenario: 's1', agent: 'oracle', rep }), [
        'a1',
        'a2',
      ]);
      rows.push(
        {
          scenario: 's1',
          agent: 'oracle',
          rep,
          armId: 'a1',
          experiment: 'x',
          outcome: 'pass',
          attempts: 1,
          metrics: metrics({
            bypassedCli: rep === 1,
            'ran db query': 3,
            note: 'text',
          }),
        },
        {
          scenario: 's1',
          agent: 'oracle',
          rep,
          armId: 'a2',
          experiment: 'x',
          outcome: 'pass',
          attempts: 1,
          metrics: metrics({ bypassedCli: false, 'ran db query': 1 }),
        }
      );
    }
    const analysis = analyzeMatrix({ spec, runId: 'x', rows, planned });
    expect(analysis.perArm[0].scorerMetrics).toEqual({
      bypassedCli: { kind: 'rate', value: 0.5, n: 2 },
      'ran db query': { kind: 'mean', value: 3, n: 2 },
    });
    const report = renderReport({ spec, runId: 'x', rows, planned });
    expect(report).toContain('| bypassedCli | 50.0% (n 2) | 0.0% (n 2) |');
    expect(report).toContain('| ran db query | 3.00 (n 2) | 1.00 (n 2) |');
    expect(report).not.toContain('note');
  });
});
