import type { RunMetrics } from '@supabase-evals/core';
import { seededRandom } from './plan.js';
import type { MatrixSpec } from './spec.js';

export type RowOutcome = 'pass' | 'fail' | 'infra_error' | 'missing';

/** One arm's final attempt in one block, as `results.jsonl` stores it. */
export type MatrixRow = {
  scenario: string;
  agent: string;
  rep: number;
  armId: string;
  experiment: string;
  outcome: RowOutcome;
  attempts: number;
  scoreOutcome?: 'pass' | 'fail' | 'honest-gap';
  claimedSuccess?: boolean;
  metrics?: RunMetrics;
  /** Failed agent CLI calls by kind: `refusal`, `wrong-surface`, `sql`, `other`. */
  failedCalls?: Record<string, number>;
  tokens?: number;
  /** Token totals of the run's final attempt; `input` includes both cache buckets. */
  usage?: TokenTotals;
  /** USD the agent itself reported for the final attempt; absent when it reports none. */
  costUsd?: number;
  wallMs?: number;
};

export type TokenTotals = {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
};

type ScoreGroup = 'level1' | 'workflow' | 'separate';

export type ReportInput = {
  spec: MatrixSpec;
  runId: string;
  rows: readonly MatrixRow[];
  /** Blocks the plan holds, by key, with the arms each should run. */
  planned: ReadonlyMap<string, readonly string[]>;
  stoppedBy?: 'maxRuns' | 'maxWallMinutes';
};

/**
 * Attempts of this arm-in-block that ended in `infra_error`, retries that went
 * on to pass or fail included: every attempt but the one that gave the outcome.
 */
export function infraAttempts(row: MatrixRow): number {
  const done = row.outcome === 'pass' || row.outcome === 'fail';
  return Math.max(0, row.attempts - (done ? 1 : 0));
}

const key = (row: Pick<MatrixRow, 'scenario' | 'agent' | 'rep'>) =>
  `${row.scenario}/${row.agent}/run-${row.rep}`;

/** A paired difference with its bootstrap interval. */
export type PairedDiff = {
  a: string;
  b: string;
  agent: string;
  diff: number;
  lo: number;
  hi: number;
  /** Two-sided bootstrap p-value (before Holm). */
  p: number;
  blocks: number;
};

type Stratum = { scenario: string; agent: string; values: number[] };

/** A linear score over per-stratum means, so the same function scores one arm or a paired difference. */
export type Aggregate = (
  means: ReadonlyArray<{ scenario: string; mean: number }>
) => number | undefined;

export function weightedAggregate(
  weights: Readonly<Record<string, number>>
): Aggregate {
  return (means) => {
    let total = 0;
    let weight = 0;
    for (const { scenario, mean } of means) {
      const w = weights[scenario] ?? 1;
      total += w * mean;
      weight += w;
    }
    return weight > 0 ? total / weight : undefined;
  };
}

/** Study overall score: mean of the usage-weighted Level 1 score and the equal-weight workflow score. */
export function studyAggregate(
  weights: Readonly<Record<string, number>>,
  groups: Readonly<Record<string, ScoreGroup>>
): Record<'level1' | 'workflow' | 'overall', Aggregate> {
  const pick = (group: ScoreGroup, aggregate: Aggregate): Aggregate => {
    return (means) =>
      aggregate(means.filter(({ scenario }) => groups[scenario] === group));
  };
  const level1 = pick('level1', weightedAggregate(weights));
  const workflow = pick('workflow', weightedAggregate({}));
  return {
    level1,
    workflow,
    overall: (means) => {
      const parts = [level1(means), workflow(means)].filter(
        (value): value is number => value !== undefined
      );
      return parts.length > 0
        ? parts.reduce((sum, value) => sum + value, 0) / parts.length
        : undefined;
    },
  };
}

function stratumMeans(strata: readonly Stratum[]) {
  // Pooled strata are scenario × agent; a scenario's weight is shared by its agents.
  const byScenario = new Map<string, number[]>();
  for (const stratum of strata) {
    if (stratum.values.length === 0) continue;
    const mean =
      stratum.values.reduce((sum, value) => sum + value, 0) /
      stratum.values.length;
    byScenario.set(stratum.scenario, [
      ...(byScenario.get(stratum.scenario) ?? []),
      mean,
    ]);
  }
  return [...byScenario].map(([scenario, means]) => ({
    scenario,
    mean: means.reduce((sum, value) => sum + value, 0) / means.length,
  }));
}

/** Point estimate and percentile interval, resampling each stratum's values with replacement. */
export function bootstrap(
  strata: readonly Stratum[],
  aggregate: Aggregate,
  options: { resamples: number; seed: number }
): { estimate?: number; lo: number; hi: number; p: number } {
  const estimate = aggregate(stratumMeans(strata));
  if (estimate === undefined) return { lo: 0, hi: 0, p: 1 };
  const random = seededRandom(options.seed);
  const samples: number[] = [];
  for (let i = 0; i < options.resamples; i++) {
    const resampled = strata.map((stratum) => ({
      ...stratum,
      values: stratum.values.map(
        () => stratum.values[Math.floor(random() * stratum.values.length)]
      ),
    }));
    const value = aggregate(stratumMeans(resampled));
    if (value !== undefined) samples.push(value);
  }
  samples.sort((x, y) => x - y);
  const at = (q: number) =>
    samples[Math.min(samples.length - 1, Math.floor(q * samples.length))];
  const below = samples.filter((value) => value <= 0).length / samples.length;
  const above = samples.filter((value) => value >= 0).length / samples.length;
  return {
    estimate,
    lo: at(0.025),
    hi: at(0.975),
    p: Math.min(1, 2 * Math.min(below, above)),
  };
}

/** Holm step-down adjustment, in input order. */
export function holm(pValues: readonly number[]): number[] {
  const order = pValues
    .map((p, index) => ({ p, index }))
    .sort((x, y) => x.p - y.p);
  const adjusted = new Array<number>(pValues.length);
  let running = 0;
  order.forEach(({ p, index }, rank) => {
    running = Math.max(running, Math.min(1, (pValues.length - rank) * p));
    adjusted[index] = running;
  });
  return adjusted;
}

export type ScopeScore = {
  weighted: number | undefined;
  equal: number | undefined;
  level1: number | undefined;
  workflow: number | undefined;
  overall: number | undefined;
};

export type ArmScores = { arm: string; byScope: Record<string, ScopeScore> };

export type ArmMetrics = {
  arm: string;
  runs: number;
  /** Attempts that ended in `infra_error`, including ones a retry recovered. */
  infraErrors: number;
  /** Of those, the ones whose retry went on to pass or fail. */
  recoveredInfra: number;
  wallsHit: number | undefined;
  wrongSurfaceCalls: number | undefined;
  helpCalls: number | undefined;
  silentWrong: number;
  honestGap: number;
  failureCauses: Record<string, number>;
  failedCalls: Record<string, number>;
  tokens: number | undefined;
  wallMs: number | undefined;
  /** The scorer's `metrics`: a boolean's rate or a number's mean over the runs that set it. */
  scorerMetrics: Record<
    string,
    { kind: 'rate' | 'mean'; value: number; n: number }
  >;
  byAgent: Record<string, { wallsHit: number | undefined }>;
};

/** Tokens and agent-reported cost for one arm and agent (or `all`). */
export type SpendRow = {
  arm: string;
  scope: string;
  runs: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  /** Runs whose agent reported a USD cost; `costUsd` sums only those. */
  pricedRuns: number;
  costUsd: number;
};

/** Everything REPORT.md states, computed from the rows. */
export function analyzeMatrix(input: ReportInput) {
  const { spec, rows, planned } = input;
  const arms = spec.arms.map((arm) => arm.id);
  const agents = [...new Set(rows.map((row) => row.agent))].sort();
  const byBlock = new Map<string, MatrixRow[]>();
  for (const row of rows) {
    byBlock.set(key(row), [...(byBlock.get(key(row)) ?? []), row]);
  }
  const isDone = (row: MatrixRow | undefined) =>
    row?.outcome === 'pass' || row?.outcome === 'fail';
  const completeBlocks = new Set<string>();
  const incompleteBlocks: string[] = [];
  for (const [blockKey, blockArms] of planned) {
    const blockRows = byBlock.get(blockKey) ?? [];
    const complete = blockArms.every((arm) =>
      isDone(blockRows.find((row) => row.armId === arm))
    );
    if (complete) completeBlocks.add(blockKey);
    else incompleteBlocks.push(blockKey);
  }
  const completeRows = rows.filter((row) => completeBlocks.has(key(row)));
  const truncated =
    input.stoppedBy !== undefined || incompleteBlocks.length > 0;

  // Completeness per stratum (scenario × agent).
  const failingStrata: string[] = [];
  for (const scenario of spec.scenarios.map(scenarioId)) {
    for (const agent of agents) {
      const strataRows = rows.filter(
        (row) => row.scenario === scenario && row.agent === agent
      );
      const complete = new Set(
        strataRows.filter((row) => completeBlocks.has(key(row))).map(key)
      ).size;
      const infra = arms.map((arm) =>
        strataRows
          .filter((row) => row.armId === arm)
          .reduce((sum, row) => sum + infraAttempts(row), 0)
      );
      if (
        complete < spec.reps - 1 ||
        Math.max(...infra) - Math.min(...infra) > 1
      ) {
        failingStrata.push(`${scenario} × ${agent}`);
      }
    }
  }

  const passValue = (row: MatrixRow) => (row.outcome === 'pass' ? 1 : 0);
  const armStrata = (arm: string, agent?: string): Stratum[] => {
    const out = new Map<string, Stratum>();
    for (const row of completeRows) {
      if (row.armId !== arm || (agent && row.agent !== agent)) continue;
      const id = `${row.scenario}/${row.agent}`;
      const stratum = out.get(id) ?? {
        scenario: row.scenario,
        agent: row.agent,
        values: [],
      };
      stratum.values.push(passValue(row));
      out.set(id, stratum);
    }
    return [...out.values()];
  };
  const pairStrata = (a: string, b: string, agent?: string): Stratum[] => {
    const out = new Map<string, Stratum>();
    for (const blockKey of completeBlocks) {
      const blockRows = byBlock.get(blockKey) ?? [];
      const rowA = blockRows.find((row) => row.armId === a);
      const rowB = blockRows.find((row) => row.armId === b);
      if (!rowA || !rowB || (agent && rowA.agent !== agent)) continue;
      const id = `${rowA.scenario}/${rowA.agent}`;
      const stratum = out.get(id) ?? {
        scenario: rowA.scenario,
        agent: rowA.agent,
        values: [],
      };
      stratum.values.push(passValue(rowA) - passValue(rowB));
      out.set(id, stratum);
    }
    return [...out.values()];
  };

  const scopes = [...agents, 'pooled'];
  const forScope = (scope: string) => (scope === 'pooled' ? undefined : scope);
  const weighted = weightedAggregate(spec.weights);
  const equal = weightedAggregate({});
  const study = spec.study
    ? studyAggregate(spec.weights, spec.study.groups)
    : undefined;

  const scores: ArmScores[] = arms.map((arm) => ({
    arm,
    byScope: Object.fromEntries(
      scopes.map((scope) => {
        const means = stratumMeans(armStrata(arm, forScope(scope)));
        return [
          scope,
          {
            weighted: weighted(means),
            equal: equal(means),
            level1: study?.level1(means),
            workflow: study?.workflow(means),
            overall: study?.overall(means),
          },
        ];
      })
    ),
  }));

  const pairs: Array<[string, string]> = [];
  for (let i = 0; i < arms.length; i++) {
    for (let j = i + 1; j < arms.length; j++) pairs.push([arms[i], arms[j]]);
  }
  const primaryAggregate = study ? study.overall : weighted;
  const diffs = (aggregate: Aggregate, seedOffset: number): PairedDiff[] =>
    pairs.flatMap(([a, b], pairIndex) =>
      scopes.map((scope, scopeIndex) => {
        const strata = pairStrata(a, b, forScope(scope));
        const result = bootstrap(strata, aggregate, {
          resamples: spec.bootstrap,
          seed: spec.seed + seedOffset + pairIndex * 97 + scopeIndex,
        });
        return {
          a,
          b,
          agent: scope,
          diff: result.estimate ?? 0,
          lo: result.lo,
          hi: result.hi,
          p: result.p,
          blocks: strata.reduce((sum, s) => sum + s.values.length, 0),
        };
      })
    );
  const primary = diffs(primaryAggregate, 1);
  const check = diffs(equal, 100_000);
  const pooledPrimary = primary.filter((diff) => diff.agent === 'pooled');
  const holmAdjusted = holm(pooledPrimary.map((diff) => diff.p));

  const perArm: ArmMetrics[] = arms.map((arm) => {
    const all = rows.filter((row) => row.armId === arm);
    const done = completeRows.filter((row) => row.armId === arm);
    const mean = (values: Array<number | undefined>) => {
      const known = values.filter((v): v is number => v !== undefined);
      return known.length
        ? known.reduce((s, v) => s + v, 0) / known.length
        : undefined;
    };
    const failedCalls: Record<string, number> = {};
    for (const row of done) {
      for (const [kind, n] of Object.entries(row.failedCalls ?? {})) {
        failedCalls[kind] = (failedCalls[kind] ?? 0) + n;
      }
    }
    const causes: Record<string, number> = {};
    for (const row of done) {
      const cause = row.metrics?.failureCause;
      if (cause) causes[cause] = (causes[cause] ?? 0) + 1;
    }
    const values = new Map<string, Array<number | boolean | string>>();
    for (const row of done) {
      for (const [name, value] of Object.entries(row.metrics?.metrics ?? {})) {
        values.set(name, [...(values.get(name) ?? []), value]);
      }
    }
    const scorerMetrics: ArmMetrics['scorerMetrics'] = {};
    for (const [name, list] of [...values].sort(([x], [y]) =>
      x.localeCompare(y)
    )) {
      const allBoolean = list.every((v) => typeof v === 'boolean');
      const allNumber = list.every((v) => typeof v === 'number');
      if (!allBoolean && !allNumber) continue;
      const numbers = list.map(Number);
      scorerMetrics[name] = {
        kind: allBoolean ? 'rate' : 'mean',
        value: numbers.reduce((sum, v) => sum + v, 0) / numbers.length,
        n: numbers.length,
      };
    }
    return {
      arm,
      runs: done.length,
      infraErrors: all.reduce((sum, row) => sum + infraAttempts(row), 0),
      recoveredInfra: all
        .filter((row) => row.outcome === 'pass' || row.outcome === 'fail')
        .reduce((sum, row) => sum + infraAttempts(row), 0),
      wallsHit: mean(done.map((row) => row.metrics?.wallsHit)),
      wrongSurfaceCalls: mean(
        done.map((row) => row.metrics?.wrongSurfaceCalls)
      ),
      helpCalls: mean(done.map((row) => row.metrics?.helpCalls)),
      silentWrong: done.filter((row) => row.metrics?.silentWrong).length,
      honestGap: done.filter((row) => row.scoreOutcome === 'honest-gap').length,
      failureCauses: causes,
      failedCalls,
      scorerMetrics,
      tokens: mean(done.map((row) => row.tokens)),
      wallMs: mean(done.map((row) => row.wallMs)),
      byAgent: Object.fromEntries(
        agents.map((agent) => [
          agent,
          {
            wallsHit: mean(
              done
                .filter((row) => row.agent === agent)
                .map((row) => row.metrics?.wallsHit)
            ),
          },
        ])
      ),
    };
  });

  // Spend covers every run that produced a result, complete block or not; an
  // attempt that ended in infra_error leaves none, so it is not in here.
  const spend: SpendRow[] = arms.flatMap((arm) =>
    [...agents, 'all'].map((scope): SpendRow => {
      const mine = rows.filter(
        (row) =>
          row.armId === arm &&
          (scope === 'all' || row.agent === scope) &&
          row.usage !== undefined
      );
      const sum = (pick: (row: MatrixRow) => number) =>
        mine.reduce((total, row) => total + pick(row), 0);
      const priced = mine.filter((row) => row.costUsd !== undefined);
      return {
        arm,
        scope,
        runs: mine.length,
        input: sum((row) => row.usage!.input),
        cacheRead: sum((row) => row.usage!.cacheRead),
        cacheWrite: sum((row) => row.usage!.cacheWrite),
        output: sum((row) => row.usage!.output),
        pricedRuns: priced.length,
        costUsd: priced.reduce((total, row) => total + row.costUsd!, 0),
      };
    })
  );

  const recommendationAllowed = !truncated && failingStrata.length === 0;
  return {
    arms,
    agents,
    scopes,
    completeBlocks: completeBlocks.size,
    plannedBlocks: planned.size,
    incompleteBlocks,
    truncated,
    failingStrata,
    recommendationAllowed,
    scores,
    primary,
    check,
    pooledPrimary,
    holmAdjusted,
    perArm,
    spend,
    // No arm advances, and no question is answered, from an incomplete run.
    verdicts:
      spec.study && recommendationAllowed
        ? studyVerdicts(spec, {
            scores,
            perArm,
            pooledPrimary,
            holmAdjusted,
            primary,
            agents,
          })
        : undefined,
  };
}

function scenarioId(scenario: string): string {
  return scenario.slice(scenario.lastIndexOf('/') + 1);
}

type VerdictInput = {
  scores: ArmScores[];
  perArm: ArmMetrics[];
  pooledPrimary: PairedDiff[];
  holmAdjusted: number[];
  primary: PairedDiff[];
  agents: string[];
};

/** The study's pre-registered rules, applied to the scores. */
export function studyVerdicts(spec: MatrixSpec, input: VerdictInput) {
  const study = spec.study!;
  const score = (arm: string, scope: string) =>
    input.scores.find((s) => s.arm === arm)?.byScope[scope];
  const metrics = (arm: string) => input.perArm.find((p) => p.arm === arm)!;
  const spark = input.scores
    .map((s) => s.arm)
    .filter((arm) => arm !== study.control);
  const byWorkflow = [...spark].sort(
    (x, y) =>
      (score(y, 'pooled')?.workflow ?? -1) -
      (score(x, 'pooled')?.workflow ?? -1)
  );
  const byOverall = [...spark].sort(
    (x, y) =>
      (score(y, 'pooled')?.overall ?? -1) - (score(x, 'pooled')?.overall ?? -1)
  );
  const lines: string[] = [];

  if (study.stage === 'screen') {
    const bestWorkflow = byWorkflow[0];
    const qualifies = spark.filter((arm) => {
      const dropForAgent = (agent: string) => {
        const best = Math.max(
          ...spark.map((other) => score(other, agent)?.overall ?? 0)
        );
        const bestArm = spark.find(
          (other) => (score(other, agent)?.overall ?? 0) === best
        )!;
        const behind = best - (score(arm, agent)?.overall ?? 0) > 0.15;
        const moreWalls =
          (metrics(arm).byAgent[agent]?.wallsHit ?? 0) >
          (metrics(bestArm).byAgent[agent]?.wallsHit ?? 0);
        return behind && moreWalls;
      };
      return arm === bestWorkflow || !input.agents.every(dropForAgent);
    });
    const selected = [
      bestWorkflow,
      ...byOverall.filter(
        (arm) => arm !== bestWorkflow && qualifies.includes(arm)
      ),
    ]
      .filter(Boolean)
      .slice(0, 3);
    const leftOut = qualifies.filter((arm) => !selected.includes(arm));
    lines.push(
      `Screen: to confirm, ${selected.join(', ') || 'none'}, plus the control \`${study.control}\`.`,
      `Best workflow score among Spark arms: \`${bestWorkflow}\` (always goes to confirm).`,
      leftOut.length > 0
        ? `Qualified but left out by the 3-arm cap: ${leftOut.join(', ')}.`
        : 'No qualifying arm was left out by the 3-arm cap.'
    );
    return { stage: 'screen' as const, selected, leftOut, lines };
  }

  // Question 1.
  const control = score(study.control, 'pooled');
  const silentRate = (arm: string) =>
    metrics(arm).runs > 0 ? metrics(arm).silentWrong / metrics(arm).runs : 0;
  let q1: 'works' | 'does not work' | 'inconclusive' = 'inconclusive';
  const bestSpark = byWorkflow[0];
  if ((control?.workflow ?? 0) >= 0.6 && bestSpark) {
    const ratioOk =
      (score(bestSpark, 'pooled')?.workflow ?? 0) >=
      0.8 * (control?.workflow ?? 0);
    const silentOk = silentRate(bestSpark) <= silentRate(study.control) + 0.05;
    q1 = ratioOk && silentOk ? 'works' : 'does not work';
  }
  lines.push(
    `Question 1 (does Spark work for agents): ${q1}. Control workflow score ${pct(control?.workflow)}; best Spark arm \`${bestSpark}\` ${pct(score(bestSpark, 'pooled')?.workflow)}; silentWrong rate ${pct(silentRate(bestSpark))} vs control ${pct(silentRate(study.control))}.`
  );

  // Question 2.
  const [leader, second] = byOverall;
  let q2 = 'no measurable difference';
  if (leader && second) {
    const index = input.pooledPrimary.findIndex(
      (d) =>
        (d.a === leader && d.b === second) || (d.a === second && d.b === leader)
    );
    const pair = input.pooledPrimary[index];
    const sign = pair && pair.a === leader ? 1 : -1;
    const diff = pair ? sign * pair.diff : 0;
    const agentsAgree = input.agents.every((agent) => {
      const perAgent = input.primary.find(
        (d) => d.agent === agent && d.a === pair?.a && d.b === pair?.b
      );
      return perAgent !== undefined && sign * perAgent.diff > 0;
    });
    const recommend =
      pair !== undefined &&
      diff >= 0.1 &&
      input.holmAdjusted[index] < 0.05 &&
      agentsAgree &&
      metrics(leader).silentWrong <= metrics(second).silentWrong;
    if (recommend) q2 = `recommend \`${leader}\``;
    lines.push(
      `Question 2 (which surface): ${q2}. \`${leader}\` leads \`${second}\` by ${pct(diff)} on the paired overall score (Holm p ${pair ? input.holmAdjusted[index].toFixed(3) : 'n/a'}, agents agree: ${agentsAgree ? 'yes' : 'no'}).`
    );
  }
  return { stage: 'confirm' as const, q1, q2, lines };
}

function pct(value: number | undefined): string {
  return value === undefined ? 'n/a' : `${(value * 100).toFixed(1)}%`;
}

function signedPct(value: number): string {
  return `${value >= 0 ? '+' : ''}${(value * 100).toFixed(1)}`;
}

export function renderReport(input: ReportInput): string {
  const a = analyzeMatrix(input);
  const out: string[] = [
    `# Matrix report: ${input.runId}`,
    '',
    `Blocks complete: ${a.completeBlocks} of ${a.plannedBlocks}. Incomplete blocks (excluded): ${a.incompleteBlocks.length}.`,
  ];
  if (input.stoppedBy) {
    out.push(`Run stopped early by \`${input.stoppedBy}\`.`);
  }
  if (!a.recommendationAllowed) {
    out.push(
      '',
      '**Numbers only, no recommendation.**' +
        (a.truncated ? ' The run is truncated.' : '') +
        (a.failingStrata.length > 0
          ? ` Strata below completeness: ${a.failingStrata.join(', ')}.`
          : '')
    );
  }
  if (a.incompleteBlocks.length > 0) {
    out.push(
      '',
      'Incomplete blocks:',
      ...a.incompleteBlocks.map((k) => `- ${k}`)
    );
  }

  out.push('', '## Scores per arm', '');
  const scoreCols = input.spec.study
    ? ['weighted', 'equal', 'level1', 'workflow', 'overall']
    : ['weighted', 'equal'];
  out.push(
    `| arm | scope | ${scoreCols.join(' | ')} |`,
    `|---|---|${scoreCols.map(() => '---').join('|')}|`
  );
  for (const score of a.scores) {
    for (const scope of a.scopes) {
      const values = score.byScope[scope] as Record<string, number | undefined>;
      out.push(
        `| ${score.arm} | ${scope} | ${scoreCols.map((c) => pct(values[c])).join(' | ')} |`
      );
    }
  }

  const diffTable = (title: string, diffs: PairedDiff[]) => {
    out.push(
      '',
      `## ${title}`,
      '',
      '| a − b | scope | diff (pts) | 95% CI | p | blocks |',
      '|---|---|---|---|---|---|'
    );
    for (const d of diffs) {
      out.push(
        `| ${d.a} − ${d.b} | ${d.agent} | ${signedPct(d.diff)} | [${signedPct(d.lo)}, ${signedPct(d.hi)}] | ${d.p.toFixed(3)} | ${d.blocks} |`
      );
    }
  };
  diffTable(
    input.spec.study
      ? 'Primary: paired overall score difference'
      : 'Primary: paired usage-weighted pass-rate difference',
    a.primary
  );
  diffTable('Check: paired equal-weight difference', a.check);

  out.push(
    '',
    '## Run metrics per arm (complete blocks)',
    '',
    '| arm | runs | infra_error (recovered) | wallsHit | wrongSurfaceCalls | --help calls | silentWrong | honest-gap | failureCause | failed calls by kind | tokens | wall (s) |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|'
  );
  const num = (value: number | undefined, digits = 2) =>
    value === undefined ? 'n/a' : value.toFixed(digits);
  const kv = (record: Record<string, number>) =>
    Object.entries(record)
      .map(([k, v]) => `${k} ${v}`)
      .join(', ') || '—';
  for (const p of a.perArm) {
    out.push(
      `| ${p.arm} | ${p.runs} | ${p.infraErrors} (${p.recoveredInfra}) | ${num(p.wallsHit)} | ${num(p.wrongSurfaceCalls)} | ${num(p.helpCalls)} | ${p.silentWrong} | ${p.honestGap} | ${kv(p.failureCauses)} | ${kv(p.failedCalls)} | ${num(p.tokens, 0)} | ${num(p.wallMs === undefined ? undefined : p.wallMs / 1000, 0)} |`
    );
  }

  const metricNames = [
    ...new Set(a.perArm.flatMap((p) => Object.keys(p.scorerMetrics))),
  ].sort();
  if (metricNames.length > 0) {
    out.push(
      '',
      '## Scorer metrics per arm (complete blocks)',
      '',
      'A boolean shows its rate over the runs that set it, a number its mean; n is the runs.',
      '',
      `| metric | ${a.perArm.map((p) => p.arm).join(' | ')} |`,
      `|---|${a.perArm.map(() => '---').join('|')}|`
    );
    for (const name of metricNames) {
      const cells = a.perArm.map((p) => {
        const m = p.scorerMetrics[name];
        if (!m) return 'n/a';
        return `${m.kind === 'rate' ? pct(m.value) : m.value.toFixed(2)} (n ${m.n})`;
      });
      out.push(`| ${name} | ${cells.join(' | ')} |`);
    }
  }

  out.push(
    '',
    '## Tokens and cost per arm',
    '',
    'Runs with a result only; an attempt that ended in `infra_error` is not counted. Input includes the cache buckets. Cost is what the agent reported; an agent that reports none shows n/a, and no price table is applied.',
    '',
    '| arm | agent | runs | input | cache read | cache write | output | input / run | output / run | cost (USD) | cost / run (USD) |',
    '|---|---|---|---|---|---|---|---|---|---|---|'
  );
  const int = (value: number) => Math.round(value).toLocaleString('en-US');
  for (const row of a.spend) {
    const per = (total: number) =>
      row.runs > 0 ? int(total / row.runs) : 'n/a';
    const priced =
      row.pricedRuns === 0
        ? 'n/a'
        : `${row.costUsd.toFixed(4)}${row.pricedRuns < row.runs ? ` (${row.pricedRuns} of ${row.runs} runs)` : ''}`;
    const perPriced =
      row.pricedRuns === 0 ? 'n/a' : (row.costUsd / row.pricedRuns).toFixed(4);
    out.push(
      `| ${row.arm} | ${row.scope} | ${row.runs} | ${int(row.input)} | ${int(row.cacheRead)} | ${int(row.cacheWrite)} | ${int(row.output)} | ${per(row.input)} | ${per(row.output)} | ${priced} | ${perPriced} |`
    );
  }

  if (a.verdicts) {
    out.push('', '## Study rules', '');
    out.push(...a.verdicts.lines.map((line) => `- ${line}`));
  } else if (input.spec.study) {
    out.push(
      '',
      '## Study rules',
      '',
      'Not applied: the run is incomplete, so no arm advances and no question is answered.'
    );
  }
  return `${out.join('\n')}\n`;
}
