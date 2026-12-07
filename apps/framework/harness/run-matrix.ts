#!/usr/bin/env tsx
/**
 * Paired comparison of CLI builds: `pnpm eval:matrix --spec <file>`.
 * See "Compare CLI builds" in CONTRIBUTING.md.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DEFAULT_RUN_METRIC_MARKERS,
  computeRunMetrics,
  isHelpCall,
  parseCliCallsLog,
  type CliCallEntry,
  type ExperimentConfig,
  type ResolvedCliSource,
  type RunMetricMarkers,
} from '@supabase-evals/core';
import { readFlag } from '../lib/cli-args.js';
import {
  buildResultRecord,
  loadEvalManifest,
  runOne,
  skipEvalReason,
} from './run-eval.js';
import type { EvalManifest } from './types.js';
import {
  classifyAttempt,
  executeBlocks,
  withAttemptCap,
  type AttemptOutcome,
} from './matrix/execute.js';
import {
  appendAttempt,
  countAttempts,
  readJson,
  scenarioProblem,
  writeFileAtomic,
} from './matrix/files.js';
import {
  blockKey,
  computeRunId,
  hashContent,
  planBlocks,
  type Block,
} from './matrix/plan.js';
import { renderReport, type MatrixRow } from './matrix/report.js';
import {
  assertBudgetAdmitsBlock,
  attemptCapMinutes,
  loadMatrixSpec,
  type MatrixSpec,
} from './matrix/spec.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

type ArmExperiment = {
  armId: string;
  agent: string;
  name: string;
  path: string;
  config: ExperimentConfig;
};

/** How long a hard-capped attempt's teardown may run on before the next attempt starts anyway. */
const ORPHAN_GRACE_MS = 5 * 60_000;

const EXPERIMENT_SUFFIX = '.experiment.ts';

async function loadArmExperiments(spec: MatrixSpec): Promise<ArmExperiment[]> {
  const out: ArmExperiment[] = [];
  for (const arm of spec.arms) {
    for (const file of arm.experiments) {
      const path = resolve(ROOT, file);
      const config = (await import(pathToFileURL(path).href))
        .default as ExperimentConfig;
      if (!config.localStack) {
        throw new Error(`${file}: a matrix arm needs a local stack runtime`);
      }
      if (config.localStack.armId !== arm.id) {
        throw new Error(
          `${file}: localStackRuntime armId is ${JSON.stringify(config.localStack.armId)}, expected ${JSON.stringify(arm.id)}`
        );
      }
      out.push({
        armId: arm.id,
        agent: config.agent.id,
        name: basename(path).replace(EXPERIMENT_SUFFIX, ''),
        path,
        config,
      });
    }
  }
  const agentsOf = (armId: string) =>
    out
      .filter((e) => e.armId === armId)
      .map((e) => e.agent)
      .sort();
  const agents = agentsOf(spec.arms[0].id);
  for (const arm of spec.arms) {
    const armAgents = agentsOf(arm.id);
    if (new Set(armAgents).size !== armAgents.length) {
      throw new Error(`arm ${arm.id} lists two experiments for one agent`);
    }
    if (armAgents.join(',') !== agents.join(',')) {
      throw new Error(
        `arm ${arm.id} runs agents ${armAgents.join(', ')}; every arm must run ${agents.join(', ')}`
      );
    }
  }
  return out;
}

async function loadScenarios(spec: MatrixSpec): Promise<EvalManifest[]> {
  const out: EvalManifest[] = [];
  for (const scenario of spec.scenarios) {
    const dir = scenario.includes('/')
      ? resolve(ROOT, scenario)
      : join(ROOT, 'evals', spec.suite, scenario);
    const manifest = await loadEvalManifest(dir, spec.suite);
    if (!manifest) throw new Error(`scenario ${scenario} has no PROMPT.md`);
    const problem = scenarioProblem(scenario, manifest.metadata);
    if (problem) throw new Error(problem);
    out.push(manifest);
  }
  const ids = out.map((ev) => ev.id);
  if (new Set(ids).size !== ids.length) {
    throw new Error('two scenarios share an eval id');
  }
  return out;
}

/** Each arm's CLI, resolved (and built) once; every experiment of an arm must agree. */
async function resolveArmSources(
  experiments: readonly ArmExperiment[]
): Promise<Record<string, ResolvedCliSource>> {
  const out: Record<string, ResolvedCliSource> = {};
  for (const experiment of experiments) {
    const resolveSource = experiment.config.localStack?.resolveCliSource;
    if (!resolveSource) {
      throw new Error(`${experiment.path}: runtime cannot resolve its CLI`);
    }
    const source = await resolveSource();
    if (source.dirty) {
      throw new Error(
        `arm ${experiment.armId}: ${source.sourcePath} has uncommitted changes; commit them so the run id names the build`
      );
    }
    const previous = out[experiment.armId];
    if (previous && JSON.stringify(previous) !== JSON.stringify(source)) {
      throw new Error(
        `arm ${experiment.armId}: its experiments resolve to different CLIs`
      );
    }
    out[experiment.armId] = source;
  }
  return out;
}

function readMarkers(spec: MatrixSpec): RunMetricMarkers {
  if (!spec.markersFile) return DEFAULT_RUN_METRIC_MARKERS;
  const table = JSON.parse(
    readFileSync(resolve(ROOT, spec.markersFile), 'utf8')
  ) as { markers?: Partial<RunMetricMarkers> };
  return { ...DEFAULT_RUN_METRIC_MARKERS, ...table.markers };
}

/** Failed agent calls by kind, for the report's secondary table. */
function failedCallKinds(
  calls: readonly CliCallEntry[],
  markers: RunMetricMarkers
): Record<string, number> {
  const kinds: Record<string, number> = {};
  for (const call of calls) {
    if (call.caller !== 'agent' || call.exit === 0 || isHelpCall(call.argv)) {
      continue;
    }
    const kind =
      call.exit === markers.refusalExit
        ? 'refusal'
        : call.stderrTail.includes(markers.pointerPrefix)
          ? 'wrong-surface'
          : call.sqlstate
            ? 'sql'
            : 'other';
    kinds[kind] = (kinds[kind] ?? 0) + 1;
  }
  return kinds;
}

type StoredResult = {
  passed?: boolean;
  outcome?: 'pass' | 'fail' | 'honest-gap';
  claimedSuccess?: boolean;
  metrics?: Record<string, number | boolean | string>;
  usage?: Array<{
    inputTokens: number;
    cacheReadInputTokens?: number;
    cacheWriteInputTokens?: number;
    outputTokens: number;
  }>;
  costUsd?: number;
  agentRunStartedAt?: number;
  agentRunEndedAt?: number;
  matrix?: { outcome: AttemptOutcome; attempt: number };
};

async function main() {
  const args = process.argv.slice(2);
  const specPath = readFlag(args, 'spec');
  if (!specPath) throw new Error('usage: pnpm eval:matrix --spec <file>');
  // pnpm runs the script from apps/framework; INIT_CWD is where it was typed.
  const { spec, raw } = loadMatrixSpec(
    resolve(process.env.INIT_CWD ?? process.cwd(), specPath)
  );

  // Before any build: the budget must hold one block at all.
  assertBudgetAdmitsBlock(
    spec.budget,
    spec.arms.length,
    spec.budget.maxWallMinutes
  );
  if (process.env.SUPABASE_CLI_REPO_PATH?.trim()) {
    throw new Error(
      'SUPABASE_CLI_REPO_PATH is set and would replace every arm’s CLI; unset it to run a matrix'
    );
  }

  const experiments = await loadArmExperiments(spec);
  const scenarios = await loadScenarios(spec);
  const markers = readMarkers(spec);

  const startedAt = Date.now();
  const sources = await resolveArmSources(experiments);
  assertBudgetAdmitsBlock(
    spec.budget,
    spec.arms.length,
    spec.budget.maxWallMinutes - (Date.now() - startedAt) / 60_000
  );

  const runId = computeRunId({
    specName: spec.name,
    specContent: raw,
    armSources: Object.fromEntries(
      Object.entries(sources).map(([arm, source]) => [
        arm,
        source.commitSha ?? source.cliVersion ?? '',
      ])
    ),
    experimentHashes: Object.fromEntries(
      experiments.map((e) => [e.path, hashContent(readFileSync(e.path))])
    ),
  });
  const runRoot = join(ROOT, 'results', 'matrix', runId);
  mkdirSync(runRoot, { recursive: true });
  writeFileSync(join(runRoot, 'spec.json'), raw);
  writeFileSync(
    join(runRoot, 'arms.lock.json'),
    `${JSON.stringify(
      spec.arms.map((arm) => ({ armId: arm.id, ...sources[arm.id] })),
      null,
      2
    )}\n`
  );
  console.log(`matrix run ${runId} → ${runRoot}`);

  const byId = new Map(scenarios.map((ev) => [ev.id, ev]));
  const experimentFor = (armId: string, agent: string) =>
    experiments.find((e) => e.armId === armId && e.agent === agent)!;
  const agents = [...new Set(experiments.map((e) => e.agent))].sort();
  const blocks = planBlocks({
    scenarios: scenarios.map((ev) => ev.id),
    agents,
    reps: spec.reps,
    arms: spec.arms.map((arm) => arm.id),
    seed: spec.seed,
    applicable: (scenario, agent, armId) =>
      !skipEvalReason(byId.get(scenario)!, experimentFor(armId, agent).config),
  });
  const runDirFor = (block: Block, armId: string) => {
    const experiment = experimentFor(armId, block.agent);
    return join(
      runRoot,
      spec.suite,
      experiment.name,
      block.scenario,
      armId,
      `run-${block.rep}`
    );
  };

  const timeoutSec = Math.round(spec.budget.attemptTimeoutMinutes * 60);
  const capMs = attemptCapMinutes(spec.budget) * 60_000;
  const attemptsFile = (block: Block, armId: string) =>
    join(runDirFor(block, armId), 'attempts.jsonl');
  const result = await executeBlocks({
    blocks,
    budget: spec.budget,
    startedAt,
    recorded: (block, armId) =>
      readJson<StoredResult>(join(runDirFor(block, armId), 'result.json'))
        ?.matrix?.outcome,
    priorAttempts: (block, armId) => countAttempts(attemptsFile(block, armId)),
    runAttempt: async (block, armId, attempt) => {
      const experiment = experimentFor(armId, block.agent);
      const ev = byId.get(block.scenario)!;
      const runDir = runDirFor(block, armId);
      mkdirSync(runDir, { recursive: true });
      const label = `${blockKey(block)} ${armId} attempt ${attempt}`;
      console.log(`⏳ RUN  ${label}`);
      const started = Date.now();
      // Written first: a kill mid-attempt still leaves the attempt on the budget.
      appendAttempt(attemptsFile(block, armId), {
        attempt,
        startedAt: started,
      });
      let outcome: AttemptOutcome;
      let error: string | undefined;
      try {
        const work = runOne(experiment.name, experiment.config, ev, block.rep, {
          runDir,
          timeoutSec,
        });
        const raced = await withAttemptCap(work, capMs);
        if (raced.capped) {
          outcome = 'infra_error';
          error = `attempt exceeded its ${capMs / 60_000} min hard cap (setup, turn, scoring and teardown)`;
          // The attempt cannot be cancelled; let its teardown finish before
          // the next one competes for the same ports and containers.
          await Promise.race([
            raced.settled,
            new Promise((resolve) => setTimeout(resolve, ORPHAN_GRACE_MS)),
          ]);
        } else {
          const res = raced.value;
          outcome = classifyAttempt({
            threw: false,
            passed: res.passed,
            stoppedReason: res.stoppedReason,
            agentExitCode: res.agentExitCode,
            toolCallCount: res.toolCallCount,
            agentRunMs: res.agentRunEndedAt - res.agentRunStartedAt,
            timeoutSec,
          });
          if (outcome === 'infra_error') {
            error = `agent stopped: ${res.stoppedReason} (exit ${res.agentExitCode})`;
          } else {
            writeFileAtomic(
              join(runDir, 'result.json'),
              JSON.stringify(
                {
                  ...buildResultRecord(
                    experiment.name,
                    experiment.config,
                    ev,
                    res
                  ),
                  matrix: { runId, outcome, attempt },
                },
                null,
                2
              )
            );
          }
        }
      } catch (e) {
        outcome = 'infra_error';
        error = e instanceof Error ? e.message : String(e);
      }
      if (error) {
        writeFileAtomic(
          join(runDir, 'infra-error.json'),
          JSON.stringify({ attempt, error }, null, 2)
        );
      }
      appendAttempt(attemptsFile(block, armId), {
        attempt,
        outcome,
        startedAt: started,
        endedAt: Date.now(),
        ...(error ? { error } : {}),
      });
      const icon =
        outcome === 'pass'
          ? '✅ PASS'
          : outcome === 'fail'
            ? '❌ FAIL'
            : '💥 INFRA';
      console.log(
        `${icon} ${label} (${Math.round((Date.now() - started) / 1000)}s)${error ? `: ${error}` : ''}`
      );
      return outcome;
    },
  });

  writeFileSync(
    join(runRoot, 'state.json'),
    `${JSON.stringify({ ...result, finishedAt: new Date().toISOString() }, null, 2)}\n`
  );
  const rows = collectRows(
    blocks,
    runDirFor,
    (armId, agent) => experimentFor(armId, agent).name,
    markers
  );
  writeFileSync(
    join(runRoot, 'results.jsonl'),
    rows.map((row) => JSON.stringify(row)).join('\n') + '\n'
  );
  const report = renderReport({
    spec,
    runId,
    rows,
    planned: new Map(blocks.map((block) => [blockKey(block), block.arms])),
    stoppedBy: result.stoppedBy,
  });
  writeFileSync(join(runRoot, 'REPORT.md'), report);
  console.log(`report → ${join(runRoot, 'REPORT.md')}`);
}

function sumOf<T>(items: readonly T[], pick: (item: T) => number): number {
  return items.reduce((sum, item) => sum + pick(item), 0);
}

/** One row per planned arm-in-block, read back from disk so a resumed run reports every session. */
export function collectRows(
  blocks: readonly Block[],
  runDirFor: (block: Block, armId: string) => string,
  experimentName: (armId: string, agent: string) => string,
  markers: RunMetricMarkers
): MatrixRow[] {
  return blocks.flatMap((block) =>
    block.arms.map((armId): MatrixRow => {
      const dir = runDirFor(block, armId);
      const base = {
        scenario: block.scenario,
        agent: block.agent,
        rep: block.rep,
        armId,
        experiment: experimentName(armId, block.agent),
        attempts: countAttempts(join(dir, 'attempts.jsonl')),
      };
      const stored = readJson<StoredResult>(join(dir, 'result.json'));
      if (!stored?.matrix) {
        return {
          ...base,
          outcome: existsSync(join(dir, 'infra-error.json'))
            ? 'infra_error'
            : 'missing',
        };
      }
      const calls = existsSync(join(dir, 'supabase-calls.jsonl'))
        ? parseCliCallsLog(
            readFileSync(join(dir, 'supabase-calls.jsonl'), 'utf8')
          )
        : [];
      return {
        ...base,
        outcome: stored.matrix.outcome,
        scoreOutcome: stored.outcome,
        claimedSuccess: stored.claimedSuccess,
        metrics: computeRunMetrics(
          calls,
          {
            passed: stored.passed ?? false,
            claimedSuccess: stored.claimedSuccess,
            metrics: stored.metrics,
          },
          markers
        ),
        failedCalls: failedCallKinds(calls, markers),
        tokens: stored.usage?.reduce(
          (sum, u) => sum + u.inputTokens + u.outputTokens,
          0
        ),
        usage: stored.usage && {
          input: sumOf(stored.usage, (u) => u.inputTokens),
          cacheRead: sumOf(stored.usage, (u) => u.cacheReadInputTokens ?? 0),
          cacheWrite: sumOf(stored.usage, (u) => u.cacheWriteInputTokens ?? 0),
          output: sumOf(stored.usage, (u) => u.outputTokens),
        },
        costUsd: stored.costUsd,
        wallMs:
          stored.agentRunEndedAt !== undefined &&
          stored.agentRunStartedAt !== undefined
            ? stored.agentRunEndedAt - stored.agentRunStartedAt
            : undefined,
      };
    })
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main()
    .then(() => process.exit(0))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
