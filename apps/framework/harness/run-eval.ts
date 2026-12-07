#!/usr/bin/env tsx
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, dirname, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { jsonSchema, tool, type ToolSet } from 'ai';
import { parseEvalMarkdown } from '@supabase-evals/core/eval-markdown';
import {
  createBareSandbox,
  frontmatterDescription,
  stripFrontmatter,
} from '@supabase-evals/sandbox';
import {
  ORACLE_ANSWER_PATH,
  ORACLE_SCRIPT_PATH,
  computeRunMetrics,
  parseCliCallsLog,
  webAccessCheck,
  type CliCallEntry,
  type EvalArm,
  type RunMetrics,
  type SandboxMount,
} from '@supabase-evals/core';
import {
  positiveInteger,
  readFlag,
  readExperimentFilters,
  readRepeatedFlag,
  readSuiteFilters,
} from '../lib/cli-args.js';
import { validateCustomMetadata } from '../lib/custom-metadata.js';
import { discoverExperimentFiles } from '../lib/experiment-files.js';
import { bootPlatformBackend } from './platform-backend.js';
import { viteBuild, vitestRun } from './project-runner.js';
import { buildSystemPrompt } from './system-prompt.js';
import {
  buildDocsResult,
  buildSkillResult,
  createJudgeRecorder,
  evalSuiteSchema,
  rehydrateTruncatedDocsResults,
  getExperimentDisplayMetadata,
  type RepoSource,
} from '@supabase-evals/core';
import type {
  AgentUsage,
  ExperimentConfig,
  EvalManifest,
  JudgeCall,
  EvalMode,
  EvalSuite,
  ToolScorer,
  LocalStackScorer,
  ScoreResult,
  SkillResult,
  DocsResult,
  ToolCallRecord,
  TranscriptPart,
} from './types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..', '..', '..');

// Fixed identifiers for the mocked hosted project a local-stack eval links to.
// Both must satisfy the CLI's format checks: ref is `^[a-z]{20}$`, token is
// `^sbp_[a-f0-9]{40}$`. platform-lite accepts whatever token it's booted with.
const HOSTED_PROJECT_REF = 'evalshostedprojectxy';
const HOSTED_ACCESS_TOKEN = 'sbp_' + '0'.repeat(40);

const rawArgs = process.argv.slice(2);
const args = new Set(rawArgs);
const FORCE = !args.has('--skip-existing');
const SMOKE = args.has('--smoke');
const DRY = args.has('--dry');
const EXPERIMENT_FILTERS = readExperimentFilters(rawArgs);
const EVAL_FILTERS = readRepeatedFlag(rawArgs, 'eval');
const SUITE_FILTERS = readSuiteFilters(rawArgs);
const RUNS = positiveInteger(readFlag(rawArgs, 'runs') ?? '1', 'runs');
// Lets the Vercel controller run one specific index in its own Sandbox.
const RUN_INDEX_FLAG = readFlag(rawArgs, 'run-index');
const RUN_INDEX = RUN_INDEX_FLAG
  ? positiveInteger(RUN_INDEX_FLAG, 'run-index')
  : undefined;
const RUN_INDEXES =
  RUN_INDEX === undefined
    ? Array.from({ length: RUNS }, (_, index) => index + 1)
    : [RUN_INDEX];
const TIMEOUT_SEC = positiveInteger(
  readFlag(rawArgs, 'timeout-sec') ?? '720',
  'timeout-sec'
);
const CONCURRENCY = positiveInteger(
  readFlag(rawArgs, 'concurrency') ?? '1',
  'concurrency'
);
const DEBUG = args.has('--debug');

/**
 * Suites left out of an unfiltered run and of `list`: they run only when
 * `--suite` names them, or from the matrix runner.
 */
export const OPT_IN_SUITES: readonly EvalSuite[] = ['spark-cli'];

/** Whether `--suite` filters (or their absence) select `suite`. */
export function suiteSelected(
  suite: EvalSuite,
  filters: readonly EvalSuite[]
): boolean {
  return filters.length === 0
    ? !OPT_IN_SUITES.includes(suite)
    : filters.includes(suite);
}

async function loadExperiments() {
  const dir = join(ROOT, 'experiments');
  const out: Array<{
    name: string;
    suite: EvalSuite;
    config: ExperimentConfig;
  }> = [];
  for (const experiment of await discoverExperimentFiles(dir)) {
    const mod = await import(pathToFileURL(experiment.path).href);
    out.push({
      name: experiment.name,
      suite: experiment.suite,
      config: mod.default as ExperimentConfig,
    });
  }
  return out;
}

async function discoverEvals(): Promise<EvalManifest[]> {
  const root = join(ROOT, 'evals');
  if (!existsSync(root)) return [];
  const out: EvalManifest[] = [];
  // evals/<suite>/<id>/. The suite folder is what CODEOWNERS scopes by.
  for (const suiteDir of readdirSync(root)) {
    const dir = join(root, suiteDir);
    if (!statSync(dir).isDirectory()) continue;
    const suite = evalSuiteSchema.parse(suiteDir);
    for (const id of readdirSync(dir)) {
      const evalDir = join(dir, id);
      if (!statSync(evalDir).isDirectory()) continue;
      const manifest = await loadEvalManifest(evalDir, suite);
      if (manifest) out.push(manifest);
    }
  }
  return out;
}

/**
 * One eval folder's manifest; undefined when it has no PROMPT.md. Custom
 * metadata is validated by the suite folder the eval sits in.
 */
export async function loadEvalManifest(
  evalDir: string,
  suite: EvalSuite
): Promise<EvalManifest | undefined> {
  const id = basename(evalDir);
  const relPath = `${relative(ROOT, evalDir)}/PROMPT.md`;
  const localDir = join(evalDir, 'local');
  const promptPath = join(evalDir, 'PROMPT.md');
  if (!existsSync(promptPath)) return undefined;
  const evalPath = join(evalDir, 'EVAL.ts');
  const metadata = parseEvalMarkdown(
    readFileSync(promptPath, 'utf8'),
    relPath
  ).metadata;
  metadata.customMetadata = await validateCustomMetadata(
    dirname(evalDir),
    metadata.customMetadata,
    relPath
  );
  const hasLocal = existsSync(localDir) && statSync(localDir).isDirectory();
  const mode: EvalMode = metadata.interface === 'cli' ? 'local-stack' : 'tools';
  if (
    metadata.startLocalStack &&
    !existsSync(join(localDir, 'supabase/config.toml'))
  ) {
    throw new Error(
      `${relPath}: startLocalStack requires local/supabase/config.toml`
    );
  }
  return {
    id,
    mode,
    metadata,
    stage: metadata.stage,
    product: metadata.product,
    suite,
    topic: metadata.topic,
    dir: evalDir,
    localDir: hasLocal ? localDir : undefined,
    promptPath,
    evalPath,
    remoteDir: join(evalDir, 'remote'),
  };
}

type ToolsSkill = { name: string; description: string; body: string };

/**
 * Tools-mode skills, read from the host `skills/` dir. Unlike local-stack
 * (where skills are installed into the sandbox and the agent reads SKILL.md
 * with its file tools), a tools-mode agent has no filesystem — so only each
 * skill's name+description is advertised in the prompt and a `load_skill` tool
 * returns the full body on demand. Same lazy/progressive-disclosure property,
 * different load mechanism. Missing skills are skipped with a warning.
 */
function loadToolsSkills(skillNames: string[]): ToolsSkill[] {
  const skills: ToolsSkill[] = [];
  for (const name of skillNames) {
    const p = join(ROOT, 'skills', name, 'SKILL.md');
    if (!existsSync(p)) {
      console.warn(
        `SKILL ${name} not found at skills/${name} — ensure the submodule is initialised (\`git submodule update --init\`); skipping`
      );
      continue;
    }
    const md = readFileSync(p, 'utf8');
    skills.push({
      name,
      description: frontmatterDescription(md),
      body: stripFrontmatter(md),
    });
  }
  return skills;
}

/**
 * Discovery listing for the tools-mode system prompt: only names+descriptions,
 * so the agent knows when a skill is relevant without its full text in context.
 * Empty when there are no skills.
 */
function buildToolsSkillsPrompt(skills: readonly ToolsSkill[]): string {
  if (skills.length === 0) return '';
  return [
    '## Available skills',
    '',
    'The following agent skills are available. Only their names and descriptions are shown — ' +
      'the full instructions are not loaded yet. When a task matches a skill, call the `load_skill` ' +
      'tool with its name to load its full instructions.',
    '',
    ...skills.map((s) => `- ${s.name}: ${s.description}`),
  ].join('\n');
}

/**
 * The agent-invoked `load_skill` tool: given a skill name it returns that
 * skill's full instructions. This is how tools-mode evals load a skill lazily
 * (the local-stack equivalent is the agent reading SKILL.md with files_read).
 * Empty toolset when there are no skills.
 */
function buildLoadSkillTool(skills: readonly ToolsSkill[]): ToolSet {
  if (skills.length === 0) return {};
  const byName = new Map(skills.map((s) => [s.name, s]));
  return {
    load_skill: tool({
      description:
        "Load an agent skill's full instructions by name. Available skills are listed in the system prompt.",
      inputSchema: jsonSchema({
        type: 'object',
        properties: {
          name: {
            type: 'string',
            description:
              'The skill name to load (as listed under Available skills).',
            enum: skills.map((s) => s.name),
          },
        },
        required: ['name'],
      }),
      execute: async (input) => {
        const name = String((input as { name?: unknown })?.name ?? '');
        const entry = byName.get(name);
        if (!entry) {
          throw new Error(
            `unknown skill "${name}"; available: ${skills.map((s) => s.name).join(', ')}`
          );
        }
        return { instructions: entry.body };
      },
    }),
  };
}

/**
 * Local-stack skill sources: resolve each skill name to its host directory so
 * the sandbox can install it with Vercel's `skills` CLI; the agent then
 * discovers each skill by reading its SKILL.md with its file tools. The
 * `skills/` entries are symlinks into the agent-skills submodule; realpath them
 * so `docker cp` copies real files, not dangling links. Missing skills are
 * skipped with a warning.
 */
function resolveSkillSources(
  skillNames: string[]
): Array<{ name: string; dir: string }> {
  const sources: Array<{ name: string; dir: string }> = [];
  for (const name of skillNames) {
    const dir = join(ROOT, 'skills', name);
    if (!existsSync(dir)) {
      console.warn(
        `SKILL ${name} not found at skills/${name} — ensure the submodule is initialised (\`git submodule update --init\`); skipping`
      );
      continue;
    }
    sources.push({ name, dir: realpathSync(dir) });
  }
  return sources;
}

function runDir(modelName: string, evalId: string, run: number) {
  return join(ROOT, 'results', modelName, evalId, `run-${run}`);
}

function resultPath(modelName: string, evalId: string, run: number) {
  return join(runDir(modelName, evalId, run), 'result.json');
}

/** Where one run's artifacts go; `pnpm eval` uses `results/<experiment>/<eval>/run-<n>`. */
export type RunPaths = { runDir: string; timeoutSec: number };

/** The prompt body: `PROMPT.<armId>.md` when it exists, else `PROMPT.md`. Frontmatter only counts in `PROMPT.md`. */
export function readPromptBody(ev: EvalManifest, armId?: string): string {
  const variant = armId ? join(ev.dir, `PROMPT.${armId}.md`) : undefined;
  if (variant && existsSync(variant)) {
    return stripFrontmatter(readFileSync(variant, 'utf8')).trim();
  }
  return parseEvalMarkdown(readFileSync(ev.promptPath, 'utf8'), ev.promptPath)
    .body;
}

/** ORACLE.sh (required) and ORACLE.answer, mounted for oracle runs only. */
function oracleMounts(ev: EvalManifest): SandboxMount[] {
  const script = join(ev.dir, 'ORACLE.sh');
  if (!existsSync(script)) {
    throw new Error(`eval ${ev.id} has no ORACLE.sh for the oracle agent`);
  }
  const answer = join(ev.dir, 'ORACLE.answer');
  return [
    { hostPath: script, containerPath: ORACLE_SCRIPT_PATH },
    ...(existsSync(answer)
      ? [{ hostPath: answer, containerPath: ORACLE_ANSWER_PATH }]
      : []),
  ];
}

function copyWithheldTests(ev: EvalManifest, workspace: string) {
  const testsDir = join(ev.dir, 'tests');
  if (existsSync(testsDir)) {
    cpSync(testsDir, join(workspace, 'tests'), { recursive: true });
  }
}

function readSessionSeedArgs(ev: EvalManifest) {
  const projectSeedSql = join(ev.remoteDir, 'project.sql');
  const logsSeedJsonl = join(ev.remoteDir, 'logs.jsonl');
  const functionsSeedDir = join(ev.remoteDir, 'functions');

  return {
    projectSeedSql: existsSync(projectSeedSql) ? projectSeedSql : undefined,
    logsSeedJsonl: existsSync(logsSeedJsonl) ? logsSeedJsonl : undefined,
    functionsSeedDir: existsSync(functionsSeedDir)
      ? functionsSeedDir
      : undefined,
    pgvector: ev.metadata.product.includes('vectors'),
  };
}

/**
 * Adapt a `{ close() }` resource to `AsyncDisposable` so it can be bound with
 * `await using` — cleanup then runs on scope exit (normal fall-through, `continue`,
 * `return`, or a throw), including when a *later* resource created in the same
 * scope throws before its own `try`/`finally` is reached.
 */
function disposable<T extends { close(): Promise<unknown> }>(
  resource: T
): T & AsyncDisposable {
  return Object.assign(resource, {
    [Symbol.asyncDispose]: async () => {
      await resource.close();
    },
  });
}

export type RunOneResult = ScoreResult & {
  judgeCalls: JudgeCall[];
  run: number;
  skills: SkillResult;
  docs: DocsResult;
  toolCalls: ToolCallRecord[];
  transcript: TranscriptPart[];
  agentReport: string;
  stoppedReason: string;
  /**
   * The system prompt the harness handed the agent, `''` for a CLI agent.
   * Recorded so a run artifact shows what the agent was told.
   */
  systemPrompt: string;
  usage?: AgentUsage;
  /** USD the agent itself reported, when it reports one. */
  costUsd?: number;
  stepCount?: number;
  toolCallCount: number;
  agentRunDurationMs: number;
  agentRunStartedAt: number;
  agentPromptAt?: number;
  agentRunEndedAt: number;
  scoringEndedAt: number;
  cliVersion?: string;
  repoSources?: Record<string, RepoSource>;
  /** Exit code of the agent process, for telling a crash from a fail. */
  agentExitCode?: number | null;
  /** Set when the runtime has an `armId`. */
  armId?: string;
  /** Set when the runtime has an `armId`. */
  runMetrics?: RunMetrics;
};

export async function runOne(
  expName: string,
  exp: ExperimentConfig,
  ev: EvalManifest,
  runIndex: number,
  paths: RunPaths
): Promise<RunOneResult> {
  const armId = ev.mode === 'local-stack' ? exp.localStack?.armId : undefined;
  const prompt = readPromptBody(ev, armId);
  const controlled = exp.controlledTools ?? false;
  const isOracle = exp.agent.id === 'oracle';
  // A CLI agent always runs in a sandbox and reads skills from disk with its
  // file tools (both modes). An in-process (ai-sdk) agent has no sandbox, so in
  // tools mode its skills are advertised in the prompt and loaded via the
  // load_skill tool. Skill sources (name+dir) are shared by both paths.
  const agentRunsInSandbox = exp.agent.runsInSandbox ?? false;
  // A per-eval `skills` override replaces the experiment's own list entirely,
  // so a scenario testing self-installed skills gets an empty list regardless
  // of which experiment runs it.
  const skillNames = controlled ? [] : (ev.metadata.skills ?? exp.skills);
  const skillSources = resolveSkillSources(skillNames);
  const availableSkills = skillSources.map((skill) => skill.name);
  const toolsSkills =
    ev.mode === 'tools' && !agentRunsInSandbox
      ? loadToolsSkills(skillNames)
      : [];
  const sessionArchive = join(paths.runDir, 'session-archive.tar.gz');
  const scorer = (await import(pathToFileURL(ev.evalPath).href)).default as
    | ToolScorer
    | LocalStackScorer;
  if (ev.mode === 'local-stack') {
    // One fresh local-stack session per scored run.
    if (!exp.localStack) {
      throw new Error(
        `eval ${ev.id} requires the CLI runtime but experiment "${expName}" does not configure a local stack runtime. ` +
          `Add \`localStack: localStackRuntime()\` (from "@supabase-evals/sandbox") to experiments/<team>/${expName}.experiment.ts.`
      );
    }
    // Boots a platform-lite backend seeded from the eval's `remote/` dir so scorers
    // that read remote state (e.g. migration history) have something to assert on.
    await using hostedBackend = ev.metadata.hostedProject
      ? disposable(
          await bootPlatformBackend({
            ...readSessionSeedArgs(ev),
            ref: HOSTED_PROJECT_REF,
            accessToken: HOSTED_ACCESS_TOKEN,
            hostname: '0.0.0.0',
            // So linked DB workflows (`db push`, `migration repair`) reach the project too.
            pgWire: true,
          })
        )
      : undefined;
    const seedPath = join(ev.dir, 'SEED.sql');
    await using session = disposable(
      await exp.localStack.startSession({
        agent: exp.agent.id,
        cliVersion: ev.metadata.cliVersion,
        localDir: ev.localDir,
        includeServices: ev.metadata.services,
        projectRunning: ev.metadata.startLocalStack ?? false,
        seedSql: existsSync(seedPath)
          ? readFileSync(seedPath, 'utf8')
          : undefined,
        mounts: isOracle ? oracleMounts(ev) : undefined,
        hosted: hostedBackend
          ? {
              port: Number(new URL(hostedBackend.url).port),
              pgPort: hostedBackend.pgPort,
              ref: hostedBackend.ref,
              accessToken: hostedBackend.accessToken,
              mgmt: hostedBackend.mgmt,
              query: hostedBackend.query,
              invokeFunction: hostedBackend.invokeFunction,
            }
          : undefined,
        skills: skillSources,
        skipCliInstall: !ev.metadata.preinstallCli,
      })
    );

    const systemPrompt = buildSystemPrompt({
      agent: exp.agent.id,
      addendum: session.promptAddendum,
    });
    const run = await exp.agent.run({
      systemPrompt,
      userPrompt: prompt,
      tools: session.tools,
      sandbox: session.sandbox,
      mcpServers: controlled ? {} : session.mcpServers,
      timeoutSec: paths.timeoutSec,
      sessionArchivePath: sessionArchive,
      arm: session.arm,
      controlledTools: controlled,
    });
    const agentRunEndedAt = Date.now();
    await session.ensureReady?.();
    // The log goes next to the result before scoring, so a scorer failure
    // still leaves it on disk.
    let cliCalls: CliCallEntry[] | undefined;
    if (session.readCliCallsLog) {
      const raw = await session.readCliCallsLog();
      mkdirSync(paths.runDir, { recursive: true });
      writeFileSync(join(paths.runDir, 'supabase-calls.jsonl'), raw);
      cliCalls = parseCliCallsLog(raw);
    }
    // Exports the workspace so scorers can run host tooling (vite/vitest) against it.
    // Withheld tests are copied in lazily, only if the scorer asks to run Vitest.
    const hostWorkspace = join(paths.runDir, 'workspace');
    rmSync(hostWorkspace, { recursive: true, force: true });
    await session.exportWorkspace(hostWorkspace);
    let copiedWithheldTests = false;
    const ensureWithheldTests = () => {
      if (copiedWithheldTests) return;
      copyWithheldTests(ev, hostWorkspace);
      copiedWithheldTests = true;
    };

    const judges = createJudgeRecorder();
    const scoredResult = await (scorer as LocalStackScorer)({
      ...session.scoringContext,
      toolCalls: run.toolCalls,
      transcript: run.transcript,
      agentReport: run.agentReport,
      judge: judges.judge,
      hostWorkspace,
      runViteBuild: () => viteBuild(hostWorkspace),
      runVitest: () => {
        ensureWithheldTests();
        return vitestRun(hostWorkspace);
      },
      ...(session.arm
        ? {
            arm: session.arm,
            cliCalls,
            preTurnStatus: session.preTurnStatus,
          }
        : {}),
    });
    const scored = controlled
      ? withWebCheck(scoredResult, run.toolCalls)
      : scoredResult;
    const scoringEndedAt = Date.now();

    // Runs after scoring so the scorer sees what the agent actually saw, not rehydrated content.
    await rehydrateTruncatedDocsResults(session.sandbox, run.toolCalls);

    // The marker names the CLI binary the sandbox actually staged; falls back to
    // the frontmatter pin only when there's no marker to read (e.g. when the agent installs the CLI).
    const marker = await session.scoringContext.environmentMarker();

    return {
      ...scored,
      judgeCalls: [...judges.finish()],
      run: runIndex,
      skills: buildSkillResult(availableSkills, run.toolCalls),
      docs: buildDocsResult(run.toolCalls),
      toolCalls: run.toolCalls,
      transcript: run.transcript,
      agentReport: run.agentReport,
      stoppedReason: run.stoppedReason,
      systemPrompt,
      usage: run.usage,
      costUsd: run.costUsd,
      stepCount: run.stepCount,
      toolCallCount: run.toolCalls.length,
      agentRunDurationMs: run.durationMs,
      agentRunStartedAt: run.startedAt,
      agentPromptAt: run.promptAt,
      agentRunEndedAt,
      scoringEndedAt,
      cliVersion: marker?.cliVersion ?? ev.metadata.cliVersion,
      repoSources: session.repoSources,
      agentExitCode: run.exitCode,
      ...(session.arm
        ? {
            armId: session.arm.id,
            runMetrics: computeRunMetrics(cliCalls ?? [], scored),
          }
        : {}),
    };
  }

  await using session = disposable(
    await exp.runtime.startSession({
      ...readSessionSeedArgs(ev),
      hostname: agentRunsInSandbox ? '0.0.0.0' : undefined,
    })
  );
  await using cliSandbox = agentRunsInSandbox
    ? disposable(
        await createBareSandbox({
          env: session.env,
          localDir: ev.localDir,
          mountDockerSocket: session.mountDockerSocket,
          skills: skillSources,
          mounts: session.mounts,
        })
      )
    : undefined;

  // A CLI agent discovers its installed skills itself. An in-process agent has
  // no filesystem, so its skills are advertised in the prompt and pulled on
  // demand via the load_skill tool instead.
  const systemPrompt = buildSystemPrompt({
    agent: exp.agent.id,
    addendum: session.promptAddendum,
    skillContext: agentRunsInSandbox
      ? undefined
      : buildToolsSkillsPrompt(toolsSkills),
  });
  const run = await exp.agent.run({
    systemPrompt,
    userPrompt: prompt,
    tools: agentRunsInSandbox ? undefined : buildLoadSkillTool(toolsSkills),
    mcpServers: controlled ? {} : session.mcpServers,
    sandbox: cliSandbox?.sandbox,
    timeoutSec: paths.timeoutSec,
    sessionArchivePath: sessionArchive,
    controlledTools: controlled,
  });
  const agentRunEndedAt = Date.now();
  const hostWorkspace = cliSandbox
    ? join(paths.runDir, 'workspace')
    : undefined;
  if (cliSandbox && hostWorkspace) {
    rmSync(hostWorkspace, { recursive: true, force: true });
    await cliSandbox.sandbox.copyToHost(
      cliSandbox.sandbox.workspace,
      hostWorkspace
    );
  }
  let copiedWithheldTests = false;
  const judges = createJudgeRecorder();
  const last = await (scorer as ToolScorer)({
    ...session.scoringContext,
    exec: cliSandbox?.sandbox.exec,
    hostWorkspace,
    runViteBuild: hostWorkspace ? () => viteBuild(hostWorkspace) : undefined,
    runVitest: hostWorkspace
      ? () => {
          if (!copiedWithheldTests) {
            copyWithheldTests(ev, hostWorkspace);
            copiedWithheldTests = true;
          }
          return vitestRun(hostWorkspace);
        }
      : undefined,
    toolCalls: run.toolCalls,
    transcript: run.transcript,
    agentReport: run.agentReport,
    judge: judges.judge,
  });
  const scored = controlled ? withWebCheck(last, run.toolCalls) : last;
  const scoringEndedAt = Date.now();

  // Runs after scoring so the scorer sees what the agent actually saw, not rehydrated content.
  if (cliSandbox)
    await rehydrateTruncatedDocsResults(cliSandbox.sandbox, run.toolCalls);

  return {
    ...scored,
    judgeCalls: [...judges.finish()],
    run: runIndex,
    skills: buildSkillResult(availableSkills, run.toolCalls),
    docs: buildDocsResult(run.toolCalls),
    toolCalls: run.toolCalls,
    transcript: run.transcript,
    agentReport: run.agentReport,
    stoppedReason: run.stoppedReason,
    systemPrompt,
    usage: run.usage,
    costUsd: run.costUsd,
    stepCount: run.stepCount,
    toolCallCount: run.toolCalls.length,
    agentRunDurationMs: run.durationMs,
    agentRunStartedAt: run.startedAt,
    agentPromptAt: run.promptAt,
    agentRunEndedAt,
    scoringEndedAt,
    // No sandbox in tools mode, so no marker to read; only the frontmatter pin applies.
    cliVersion: ev.metadata.cliVersion,
    repoSources: session.repoSources,
    agentExitCode: run.exitCode,
  };
}

/** Adds the controlled-tools web check; a run that reached the web fails. */
function withWebCheck(
  result: ScoreResult,
  toolCalls: ToolCallRecord[]
): ScoreResult {
  const check = webAccessCheck(toolCalls);
  return {
    ...result,
    passed: result.passed && check.passed,
    checks: [...(result.checks ?? []), check],
    ...(check.passed || result.outcome === undefined
      ? {}
      : { outcome: 'fail' as const }),
  };
}

/** The `result.json` record for one run. */
export function buildResultRecord(
  experiment: string,
  config: ExperimentConfig,
  ev: EvalManifest,
  res: RunOneResult
) {
  return {
    experiment,
    experimentDisplay: getExperimentDisplayMetadata(config),
    eval: ev.id,
    ...ev.metadata,
    suite: ev.suite,
    ...res,
  };
}

function formatPlanLine(
  name: string,
  config: ExperimentConfig,
  ev: EvalManifest
): string {
  const head = `PLAN ${name} x ${ev.id}  stage=${ev.stage} suite=${ev.suite}`;
  if (ev.mode === 'local-stack') {
    return `${head} mode=local-stack runtime=${config.localStack?.id} model=${config.agent.modelId}`;
  }
  return `${head} mode=tools runtime=${config.runtime.id} model=${config.agent.modelId}`;
}

function formatRunSummary(res: ScoreResult): string {
  if (!res.checks?.length) return '';
  const passed = res.checks.filter((check) => check.passed).length;
  return `checks ${passed}/${res.checks.length}`;
}

async function runConcurrent<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>
): Promise<void> {
  const queue = [...items];
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      let item: T | undefined;
      while ((item = queue.shift()) !== undefined) await fn(item);
    }
  );
  await Promise.all(workers);
}

export function skipEvalReason(ev: EvalManifest, config: ExperimentConfig) {
  if (ev.mode === 'tools' && ev.localDir && !config.agent.runsInSandbox) {
    return 'starter files require a sandboxed agent';
  }
  if (ev.mode === 'local-stack' && !config.localStack) {
    return 'no local stack runtime. Add localStack: localStackRuntime() from @supabase-evals/sandbox';
  }
  const armId = config.localStack?.armId;
  if (
    ev.mode === 'local-stack' &&
    armId !== undefined &&
    ev.metadata.arms !== undefined &&
    !ev.metadata.arms.includes(armId)
  ) {
    return `arms: ${ev.metadata.arms.join(', ')} excludes ${armId}`;
  }
  if (config.skipEval?.(ev)) return 'skipEval';
}

async function main() {
  if (rawArgs.filter((a) => a !== '--')[0] === 'list') {
    const experiments = await loadExperiments();
    let filtered = experiments.filter((e) =>
      suiteSelected(e.suite, SUITE_FILTERS)
    );
    if (EVAL_FILTERS.length > 0) {
      // Drop experiments that would skip every requested eval, so callers
      // building an experiment x eval matrix (e.g. the eval-refresh workflow)
      // don't plan a pair that will produce no results — and no artifact —
      // to upload.
      const evals = (await discoverEvals()).filter((ev) =>
        EVAL_FILTERS.includes(ev.id)
      );
      filtered = filtered.filter(({ config, suite }) =>
        evals.some((ev) => ev.suite === suite && !skipEvalReason(ev, config))
      );
    }
    console.log(JSON.stringify(filtered.map((e) => `${e.suite}/${e.name}`)));
    return;
  }

  const allExperiments = await loadExperiments();
  const evals = await discoverEvals();
  if (EVAL_FILTERS.length > 0) {
    const evalIds = new Set(evals.map((e) => e.id));
    const missing = EVAL_FILTERS.filter((evalId) => !evalIds.has(evalId));
    if (missing.length > 0) {
      throw new Error(`no eval matched: ${missing.join(',')}`);
    }
  }

  const suiteFiltered = evals.filter(
    (ev) =>
      (EVAL_FILTERS.length === 0 || EVAL_FILTERS.includes(ev.id)) &&
      suiteSelected(ev.suite, SUITE_FILTERS)
  );

  if (suiteFiltered.length === 0) {
    const filter = [
      EVAL_FILTERS.length > 0 ? `eval=${EVAL_FILTERS.join(',')}` : undefined,
      SUITE_FILTERS.length > 0 ? `suite=${SUITE_FILTERS.join(',')}` : undefined,
    ]
      .filter(Boolean)
      .join(' ');
    const optIn =
      SUITE_FILTERS.length === 0
        ? ` (opt-in suites need --suite: ${OPT_IN_SUITES.join(', ')})`
        : '';
    throw new Error(`no evals matched ${filter}${optIn}`);
  }

  const suites = new Set(suiteFiltered.map((ev) => ev.suite));
  const missing = [...suites].flatMap((suite) =>
    EXPERIMENT_FILTERS.filter(
      (name) =>
        !allExperiments.some(
          (experiment) => experiment.suite === suite && experiment.name === name
        )
    ).map((name) => `${suite}/${name}`)
  );
  if (missing.length > 0) {
    throw new Error(`no experiment matched: ${missing.join(', ')}`);
  }
  const experiments = allExperiments.filter(
    (experiment) =>
      suites.has(experiment.suite) &&
      (EXPERIMENT_FILTERS.length === 0 ||
        EXPERIMENT_FILTERS.includes(experiment.name))
  );

  // Suppress noisy supabase-js logs from expected failures; --debug keeps them visible.
  const stderr = console.error;
  if (!DEBUG) console.error = () => undefined;

  console.log(
    `${experiments.length} experiment(s), ${suiteFiltered.length} eval(s), ` +
      `runs=${RUN_INDEXES.join(',')}, timeout=${TIMEOUT_SEC}s, ` +
      `concurrency=${CONCURRENCY}`
  );

  const allWork: Array<{
    experimentPath: string;
    experiment: string;
    config: ExperimentConfig;
    ev: EvalManifest;
    run: number;
  }> = [];

  for (const { name: experiment, suite, config } of experiments) {
    const experimentPath = `${suite}/${experiment}`;
    if (!DRY) {
      try {
        config.agent.assertReady();
      } catch (e) {
        stderr(
          `SKIP ${experimentPath} (${e instanceof Error ? e.message : String(e)})`
        );
        continue;
      }
    }

    const smokeStages = new Set<string>();
    for (const ev of suiteFiltered) {
      if (ev.suite !== suite) continue;
      const reason = skipEvalReason(ev, config);
      if (reason) {
        console.log(`SKIP ${experimentPath} x ${ev.id} (${reason})`);
        continue;
      }
      const smokeKey = `${ev.suite}/${ev.stage}`;
      if (SMOKE && smokeStages.has(smokeKey)) continue;
      if (SMOKE) smokeStages.add(smokeKey);
      if (DRY) {
        console.log(formatPlanLine(experimentPath, config, ev));
        continue;
      }
      for (const run of RUN_INDEXES) {
        if (!FORCE && existsSync(resultPath(experimentPath, ev.id, run))) {
          console.log(
            `SKIP ${experimentPath} x ${ev.id} run ${run} (already ran)`
          );
          continue;
        }
        allWork.push({ experimentPath, experiment, config, ev, run });
      }
    }
  }

  let localStackTurn = Promise.resolve();
  const errored: Error[] = [];

  const runWork = async ({
    experimentPath,
    experiment,
    config,
    ev,
    run: runIndex,
  }: (typeof allWork)[number]) => {
    const out = resultPath(experimentPath, ev.id, runIndex);
    const label = `${experimentPath} x ${ev.id} run ${runIndex}`;
    const start = Date.now();
    console.log(`⏳ RUN  ${label}`);
    const run = async () => {
      try {
        const res = await runOne(experimentPath, config, ev, runIndex, {
          runDir: runDir(experimentPath, ev.id, runIndex),
          timeoutSec: TIMEOUT_SEC,
        });
        mkdirSync(dirname(out), { recursive: true });
        writeFileSync(
          out,
          JSON.stringify(
            buildResultRecord(experiment, config, ev, res),
            null,
            2
          )
        );
        const elapsed = Math.round((Date.now() - start) / 1000);
        console.log(
          `${res.passed ? '✅ PASS' : '❌ FAIL'} ${label} (${formatRunSummary(res)}, ${elapsed}s)\n   → ${relative(ROOT, out)}`
        );
      } catch (e) {
        errored.push(new Error(label, { cause: e }));
        const elapsed = Math.round((Date.now() - start) / 1000);
        stderr(
          `💥 ERR  ${label}: ${e instanceof Error ? e.message : String(e)} (${elapsed}s)`
        );
      }
    };
    if (ev.mode !== 'local-stack') return run();
    const prev = localStackTurn;
    let release!: () => void;
    localStackTurn = new Promise((r) => (release = r));
    await prev;
    try {
      await run();
    } finally {
      release();
    }
  };

  await runConcurrent(allWork, CONCURRENCY, runWork);
  console.error = stderr;

  if (errored.length > 0) {
    throw new AggregateError(errored, `${errored.length} eval(s) errored`);
  }
}

// Only when this file is the entry point. Importing it (a unit test reaching
// for one of its helpers) must not dispatch a run or call process.exit.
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
