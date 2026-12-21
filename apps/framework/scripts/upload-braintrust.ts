#!/usr/bin/env tsx
/**
 * Uploads scored runs with one Braintrust experiment per local experiment and
 * one row per run. Agent messages and tool calls become child spans.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  judgeCallSchema,
  modelUsageSchema,
  type AgentUsage,
  type EvalSuite,
  type JudgeCall,
  type SandboxUsage,
} from '@supabase-evals/core/eval-metadata';
import {
  normalizeExperimentName,
  positiveInteger,
  readFlag,
  readRepeatedFlag,
  readSuiteFilters,
} from '../lib/cli-args.js';
import {
  findResultPaths,
  loadExperimentMetadata,
  readPrompt,
  readResultFiles,
  ROOT,
  type ExperimentMetadata,
  type PromptData,
  type ResultFile,
} from '../lib/result-files.js';
import { type McpTrace, mcpTraceSchema } from '../harness/mcp-trace.js';
import type { BraintrustState, Span } from 'braintrust';

const rawArgs = process.argv.slice(2);
const EXPERIMENT_FILTERS = readRepeatedFlag(rawArgs, 'experiment').map(
  normalizeExperimentName
);
const EVAL_FILTERS = readRepeatedFlag(rawArgs, 'eval');
const SUITE_FILTERS = readSuiteFilters(rawArgs);
const DRY = rawArgs.includes('--dry');
// `eval:upload` passes this cutoff to select files written by its run.
const SINCE = Number(readFlag(rawArgs, 'since') ?? 0);
// Opt-in. Without it `expected_runs` is omitted.
const runsFlag = readFlag(rawArgs, 'runs');
const EXPECTED_RUNS =
  runsFlag === undefined ? undefined : positiveInteger(runsFlag, 'runs');

const requestUsageSchema = modelUsageSchema.omit({ model: true });
const transcriptPartSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('message'),
    role: z.enum(['system', 'user', 'assistant']),
    content: z.string(),
    ts: z.number().optional(),
    requestId: z.string().optional(),
    usage: requestUsageSchema.optional(),
  }),
  z.object({
    type: z.literal('tool_call'),
    name: z.string(),
    input: z.record(z.string(), z.unknown()).default({}),
    output: z.unknown().optional(),
    error: z.string().optional(),
    ts: z.number().optional(),
    resultTs: z.number().optional(),
    id: z.string().optional(),
    cwd: z.string().optional(),
    requestId: z.string().optional(),
    usage: requestUsageSchema.optional(),
  }),
]);
export const transcriptSchema = z.array(transcriptPartSchema).catch([]);
const judgeCallsSchema = z.array(judgeCallSchema).catch([]);
type TranscriptPart = z.infer<typeof transcriptPartSchema>;

interface ExperimentGroup {
  experiment: string;
  suite: EvalSuite;
  rows: PendingRow[];
}

interface PendingRow {
  evalId: string;
  prompt: string;
  agentReport: string;
  passed: boolean;
  checks: unknown;
  judgeCalls: JudgeCall[];
  modelId?: string;
  modelProvider?: string;
  transcript: TranscriptPart[];
  mcpTrace?: McpTrace;
  toolLabels: (string | undefined)[];
  metadata: Record<string, unknown>;
  metrics: Record<string, number>;
  /** The run's `session-archive.tar.gz`, when the harness wrote one. */
  sessionArchivePath?: string;
  /** Unix seconds. */
  startTime?: number;
  endTime?: number;
  /** When the CLI recorded the prompt; absent on older results. */
  promptTime?: number;
  /** When `agent.run()` returned and scoring began; absent on older results. */
  agentEndTime?: number;
  scoringEndTime?: number;
}

function git(...args: string[]): string | undefined {
  try {
    return execFileSync('git', args, {
      cwd: ROOT,
      encoding: 'utf8',
      // Most commits have no exact tag, so suppress the expected error.
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return undefined;
  }
}

// A detached Actions checkout reports `HEAD`, so prefer its branch variables.
// https://docs.github.com/en/actions/reference/workflows-and-actions/variables
function branchName(): string | undefined {
  return (
    process.env.GITHUB_HEAD_REF ||
    process.env.GITHUB_REF_NAME ||
    git('rev-parse', '--abbrev-ref', 'HEAD')
  );
}

function repoInfo() {
  const commit = git('rev-parse', 'HEAD');
  if (!commit) {
    return undefined;
  }
  return {
    commit,
    branch: branchName(),
    tag: git('describe', '--tags', '--exact-match') ?? null,
    dirty: (git('status', '--porcelain') ?? '') !== '',
    author_name: git('log', '-1', '--format=%an'),
    author_email: git('log', '-1', '--format=%ae'),
    commit_message: git('log', '-1', '--format=%s'),
    commit_time: git('log', '-1', '--format=%cI'),
  };
}

/**
 * Source and Updated are hidden in some views, so we include them in the
 * experiment name for convenience.
 */
export function experimentName(
  experiment: string,
  suite: string,
  commit: string | undefined,
  stamp: string
) {
  const sha = commit ? `@${commit.slice(0, 7)}` : '';
  return `${suite}-${experiment}${sha}-${stamp}`;
}

// 20260923T1339Z. UTC so runs from different zones sort against each other.
export function utcStamp(date: Date) {
  return `${date.toISOString().replace(/[:-]/g, '').slice(0, 13)}Z`;
}

// The app double-encodes filter text, so `text` is encoded here and again
// with the whole param.
export function runViewUrl(experimentUrl: string, runId: string) {
  const base = experimentUrl.slice(0, experimentUrl.lastIndexOf('/'));
  const search = JSON.stringify({
    filter: [
      {
        text: encodeURIComponent(`metadata.run_id = "${runId}"`),
        label: encodeURIComponent(`metadata.run_id equals ${runId}`),
        originType: 'form',
      },
    ],
  });
  return `${base}?search=${encodeURIComponent(search)}`;
}

/**
 * `inputTokens` already includes cache buckets, matching Braintrust's
 * `prompt_tokens` convention.
 * https://www.braintrust.dev/docs/instrument/advanced-tracing
 */
export function tokenMetrics(
  usage: AgentUsage | undefined
): Record<string, number> {
  if (!usage?.length) {
    return {};
  }
  let prompt = 0;
  let cached = 0;
  let cacheCreate = 0;
  let completion = 0;
  for (const u of usage) {
    prompt += u.inputTokens ?? 0;
    cached += u.cacheReadInputTokens ?? 0;
    cacheCreate += u.cacheWriteInputTokens ?? 0;
    completion += u.outputTokens ?? 0;
  }
  const metrics: Record<string, number> = {
    prompt_tokens: prompt,
    completion_tokens: completion,
    tokens: prompt + completion,
  };
  if (cached) {
    metrics.prompt_cached_tokens = cached;
  }
  if (cacheCreate) {
    metrics.prompt_cache_creation_tokens = cacheCreate;
  }
  return metrics;
}

/**
 * Maps only the counts the provider reported, so missing usage stays missing.
 * https://github.com/braintrustdata/braintrust-spec/blob/b068e39112e081e45b6070e035877f1e2e83f9b7/skills/instrumentation-spec/references/features/token-and-cost-metrics.md#canonical-metrics
 */
export function judgeMetrics(
  usage: JudgeCall['usage']
): Record<string, number> {
  const metrics: Record<string, number> = {};
  const set = (key: string, value: number | undefined) => {
    if (value !== undefined) metrics[key] = value;
  };
  set('prompt_tokens', usage.inputTokens);
  set('prompt_cached_tokens', usage.cacheReadInputTokens);
  set('prompt_cache_creation_tokens', usage.cacheWriteInputTokens);
  set('completion_tokens', usage.outputTokens);
  set('completion_reasoning_tokens', usage.reasoningTokens);
  if (usage.inputTokens !== undefined && usage.outputTokens !== undefined) {
    metrics.tokens = usage.inputTokens + usage.outputTokens;
  }
  return metrics;
}

/** Vercel Sandbox usage as run-level metrics. Unreported fields stay missing. */
export function sandboxMetrics(
  usage: SandboxUsage | undefined
): Record<string, number> {
  const metrics: Record<string, number> = {};
  const set = (key: string, value: number | undefined) => {
    if (value !== undefined) metrics[key] = value;
  };
  set('sandbox_active_cpu_ms', usage?.activeCpuDurationMs);
  set('sandbox_duration_ms', usage?.duration);
  set('sandbox_memory_mb', usage?.memory);
  set('sandbox_egress_bytes', usage?.networkTransfer?.egress);
  set('sandbox_ingress_bytes', usage?.networkTransfer?.ingress);
  return metrics;
}

function toolLabels(toolCalls: unknown): (string | undefined)[] {
  if (!Array.isArray(toolCalls)) {
    return [];
  }
  return toolCalls.map((call) => {
    const { path, command, url } = z
      .object({
        path: z.string().optional(),
        command: z.string().optional(),
        url: z.string().optional(),
      })
      .catch({})
      .parse(call);
    if (path) {
      return basename(path);
    }
    return command ? summarize(unwrapShell(command)) : url;
  });
}

// Codex runs every command as `/bin/bash -lc "<command>"`, sometimes joining
// mixed quote segments (`"apply_patch <<'PATCH' … PATCH'`), so only the outer
// quote on each side is dropped.
export function unwrapShell(command: string): string {
  const match = command.match(/^\/bin\/(?:ba|z)?sh -lc ([\s\S]*)$/);
  return match ? match[1].replace(/^["']|["']$/g, '') : command;
}

function summarize(command: string): string {
  const line = command.trim().replace(/\s+/g, ' ');
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

function prUrl(): Record<string, string> {
  const repo = process.env.GITHUB_REPOSITORY;
  const prNumber = process.env.GITHUB_REF?.match(/^refs\/pull\/(\d+)\//)?.[1];
  return repo && prNumber
    ? { pr_url: `https://github.com/${repo}/pull/${prNumber}` }
    : {};
}

export function relatedPrLines(urls: string[]) {
  return urls.length
    ? [
        '**Related PRs:**',
        '',
        ...urls.map((url) => `- [#${url.split('/').pop()}](${url})`),
        '',
      ]
    : ['**Related PRs:** (none)', ''];
}

export function ciRunUrl() {
  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
  return GITHUB_SERVER_URL && GITHUB_REPOSITORY && GITHUB_RUN_ID
    ? {
        ci_run_url: `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`,
      }
    : {};
}

export function scheduleName() {
  const value = process.env.EVAL_SCHEDULE_NAME?.trim();
  return value ? { schedule_name: value } : {};
}

export function ciRunCreatedAt() {
  const value = process.env.EVAL_CI_RUN_CREATED_AT?.trim();
  if (!value) {
    return {};
  }
  if (!z.iso.datetime().safeParse(value).success) {
    throw new Error(
      `EVAL_CI_RUN_CREATED_AT must be an ISO 8601 timestamp, got "${value}"`
    );
  }
  return { ci_run_created_at: value };
}

async function* collectGroups(
  experimentMetadata: Map<string, ExperimentMetadata>
): AsyncGenerator<ExperimentGroup> {
  const paths = await findResultPaths({
    includeExperiment: (experiment) =>
      EXPERIMENT_FILTERS.length === 0 ||
      EXPERIMENT_FILTERS.includes(normalizeExperimentName(experiment)),
    includeEval: (evalId) =>
      EVAL_FILTERS.length === 0 || EVAL_FILTERS.includes(evalId),
  });
  const promptCache = new Map<string, PromptData>();
  const groups = new Map<
    string,
    { suite: EvalSuite; experiment: string; paths: typeof paths }
  >();
  for (const path of paths) {
    if (!promptCache.has(path.evalId)) {
      promptCache.set(path.evalId, await readPrompt(path.evalId));
    }
    // Use the current prompt's suite when an eval has moved.
    const suite = promptCache.get(path.evalId)?.suite ?? path.suite;
    if (SUITE_FILTERS.length && !SUITE_FILTERS.includes(suite)) {
      continue;
    }
    const key = `${suite}/${path.experiment}`;
    const group = groups.get(key) ?? {
      suite,
      experiment: path.experiment,
      paths: [],
    };
    group.paths.push(path);
    groups.set(key, group);
  }
  for (const [key, { suite, experiment, paths: groupPaths }] of groups) {
    const files = readResultFiles(groupPaths, (sourcePath, message) =>
      console.warn(`⚠️  skipping ${sourcePath}: ${message}`)
    );
    const rows = await loadExperimentRows(
      files,
      suite,
      experimentMetadata.get(key),
      promptCache
    );
    if (rows.length) {
      yield { suite, experiment, rows };
    }
  }
}

async function loadExperimentRows(
  files: AsyncIterable<ResultFile>,
  suite: EvalSuite,
  meta: ExperimentMetadata | undefined,
  promptCache: Map<string, PromptData>
): Promise<PendingRow[]> {
  const rows: PendingRow[] = [];

  for await (const { result, sourcePath, absolutePath } of files) {
    const promptData = promptCache.get(result.eval);
    if (!promptData && !result.suite) {
      console.warn(`⚠️  skipping ${sourcePath}: eval has no suite`);
      continue;
    }

    const display = result.experimentDisplay ?? meta?.display;
    const durationMs =
      result.agentRunDurationMs ??
      (typeof result.durationMs === 'number' ? result.durationMs : undefined);
    const { mtimeMs } = await stat(absolutePath);
    if (mtimeMs < SINCE) {
      continue;
    }
    // Older results record only a duration, so derive the window from mtime.
    const endTime = durationMs ? mtimeMs / 1000 : undefined;
    const transcript = transcriptSchema.parse(result.transcript);
    const sessionArchivePath = join(
      dirname(absolutePath),
      'session-archive.tar.gz'
    );

    rows.push({
      evalId: result.eval,
      prompt: promptData?.prompt ?? '',
      agentReport:
        typeof result.agentReport === 'string' ? result.agentReport : '',
      passed: result.passed === true,
      checks: result.checks,
      judgeCalls: judgeCallsSchema.parse(result.judgeCalls),
      modelId: display?.modelId,
      modelProvider: display?.modelProvider,
      transcript,
      mcpTrace: mcpTraceSchema.catch([]).parse(result.mcpTrace),
      toolLabels: toolLabels(result.toolCalls),
      sessionArchivePath: existsSync(sessionArchivePath)
        ? sessionArchivePath
        : undefined,
      metadata: {
        eval: result.eval,
        run: result.run,
        // Decomposed so each is independently filterable in the UI.
        agent: display?.agent,
        model_provider: display?.modelProvider,
        model_id: display?.modelId,
        reasoning_effort: display?.reasoningEffort,
        eval_suite: suite,
        stage: promptData?.stage ?? result.stage,
        interface: promptData?.interface ?? result.interface,
        skills: result.skills ?? { available: [], loaded: [] },
        docs: result.docs,
        product: promptData?.product ?? result.product ?? [],
        topic: promptData?.topic ?? result.topic ?? [],
        source_path: sourcePath,
        cli_version: result.cliVersion ?? promptData?.cliVersion,
        custom_metadata: promptData
          ? promptData.customMetadata
          : result.customMetadata,
        repo_sources: result.repoSources,
      },
      // Braintrust sums tokens across a trace's spans, so only LLM spans carry
      // them. `aiSdkAgent` records no per-request usage, so its rows show none.
      // https://braintrust.dev/docs/reference/sql/query-structure#summary
      metrics: {
        // Preserve the harness's own step and tool-call counts.
        ...(typeof result.stepCount === 'number'
          ? { step_count: result.stepCount }
          : {}),
        ...(typeof result.toolCallCount === 'number'
          ? { tool_call_count: result.toolCallCount }
          : {}),
        ...sandboxMetrics(result.sandboxUsage),
      },
      promptTime: sec(result.agentPromptAt),
      agentEndTime: sec(result.agentRunEndedAt),
      scoringEndTime: sec(result.scoringEndedAt),
      ...runWindow(
        transcript,
        result.agentRunStartedAt && result.scoringEndedAt
          ? {
              startTime: result.agentRunStartedAt / 1000,
              endTime: result.scoringEndedAt / 1000,
            }
          : endTime && durationMs
            ? { startTime: endTime - durationMs / 1000, endTime }
            : {}
      ),
    });
  }
  return rows;
}

/**
 * Widens the run window to cover transcript timestamps, since the mtime
 * fallback lands after scoring. Transcript times come from the sandbox clock,
 * which Docker shares with the host (<300ms apart on Docker Desktop), so skew
 * is absorbed by widening and clamping rather than corrected.
 */
function runWindow(
  transcript: TranscriptPart[],
  derived: { startTime?: number; endTime?: number }
): { startTime?: number; endTime?: number } {
  const times = transcript
    .flatMap((part) => [
      part.ts,
      part.type === 'tool_call' ? part.resultTs : undefined,
    ])
    .filter((ms) => ms !== undefined)
    .map((ms) => ms / 1000);
  if (!times.length) {
    return derived;
  }
  return {
    startTime: Math.min(...times, derived.startTime ?? Infinity),
    endTime: Math.max(...times, derived.endTime ?? -Infinity),
  };
}

type StartSpanArgs = Parameters<Span['startSpan']>[0];
type LogEvent = Parameters<Span['log']>[0];
/** The slice of `Span` we use, so tests can record spans. */
export interface SpanSink {
  startSpan(args: StartSpanArgs): SpanSink;
  log(event: LogEvent): void;
  end(args?: { endTime?: number }): unknown;
}

function agentStart(row: Pick<PendingRow, 'startTime' | 'mcpTrace'>) {
  return row.mcpTrace?.length
    ? Math.min(
        row.startTime ?? Infinity,
        ...row.mcpTrace.map((rpc) => rpc.start / 1000)
      )
    : row.startTime;
}

function logMcpTrace(parent: SpanSink, messages: McpTrace = []) {
  const servers = new Map<string, McpTrace>();
  for (const rpc of messages) {
    const trace = servers.get(rpc.server);
    if (trace) trace.push(rpc);
    else servers.set(rpc.server, [rpc]);
  }

  let endTime: number | undefined;
  for (const [server, trace] of servers) {
    const shortName = server.replace(/-mcp$/, '') || server;
    const label = servers.has(shortName) ? server : shortName;
    endTime = latest(endTime, logMcpServer(parent, label, trace));
  }
  return endTime;
}

const failedToolResult = z.object({
  isError: z.literal(true),
  structuredContent: z.object({ error: z.string() }).nullish().catch(null),
  content: z.array(z.unknown()).catch([]),
});
const textBlock = z.object({ type: z.literal('text'), text: z.string() });

/** Keep the error summary short. The span output retains the full response. */
function toolErrorMessage(result: unknown, name: string) {
  const failure = failedToolResult.safeParse(result).data;
  if (!failure) return;

  const messages = [
    failure.structuredContent?.error,
    ...failure.content.map((block) => textBlock.safeParse(block).data?.text),
  ];

  for (const message of messages) {
    const summary = message
      ?.trim()
      .split('\n', 1)[0]
      .replace(/^(?:Error:\s*)+/, '')
      .trim();
    if (summary) return summary;
  }

  return `${name} failed`;
}

function logMcpServer(parent: SpanSink, label: string, trace: McpTrace) {
  const group = parent.startSpan({
    name: `MCP (${label})`,
    type: 'task',
    startTime: Math.min(...trace.map((rpc) => rpc.start)) / 1000,
  });
  for (const { server, from, request, response, start, end } of trace) {
    // https://github.com/braintrustdata/braintrust-spec/blob/main/skills/instrumentation-spec/references/features/mcp-servers.md#span-model
    const method = request.method;
    const name =
      method === 'tools/call' || method === 'prompts/get'
        ? z.object({ name: z.string() }).safeParse(request.params).data?.name
        : undefined;
    const span = group.startSpan({
      name: name ? `${method} ${name}` : method,
      type: method === 'tools/call' ? 'tool' : 'function',
      startTime: start / 1000,
    });
    const metadata: Record<string, unknown> = {
      server,
      from,
      'mcp.method.name': method,
    };
    if (request.id != null) {
      metadata['jsonrpc.request.id'] = String(request.id);
      metadata.responseCaptured = response !== undefined;
    }
    if (method === 'tools/call' && name) metadata['gen_ai.tool.name'] = name;

    const event: LogEvent = { input: request, output: response, metadata };
    if (response?.error) {
      event.error = JSON.stringify(response.error);
    } else if (method === 'tools/call') {
      const error = toolErrorMessage(response?.result, name ?? method);
      if (error) event.error = error;
    }

    span.log(event);
    span.end({ endTime: end / 1000 });
  }
  const endTime = Math.max(...trace.map((rpc) => rpc.end)) / 1000;
  group.end({ endTime });
  return endTime;
}

/**
 * Mirrors Braintrust's Claude Code tracing under the Eval() `task` span: one
 * LLM span per model request, with its tool calls as siblings, and the score
 * span as a sibling of `execution`. Each LLM span's input is the conversation so
 * far, which is what the Thread view renders.
 * https://github.com/braintrustdata/braintrust-coding-agent-plugins/blob/c0346dcdb16ae9f136b3abf83efb6458191f9300/bt-daemon/src/translate/claude.rs#L1173-L1300
 * https://github.com/braintrustdata/braintrust-spec/blob/b068e39112e081e45b6070e035877f1e2e83f9b7/skills/instrumentation-spec/references/features/eval-spans.md#trace-shape
 *
 * An LLM span starts where the latest earlier span ended, since the agent only
 * writes a request's timestamps once its blocks finish generating. Braintrust's
 * Claude Code translator starts it at the first block instead, which leaves the
 * generation time as a gap. Their Codex translator does what we do.
 * https://github.com/braintrustdata/braintrust-coding-agent-plugins/blob/c0346dcdb16ae9f136b3abf83efb6458191f9300/bt-daemon/src/translate/codex.rs#L929-L932
 *
 *   eval                      0s → 50s
 *   ├─ execution              0s → 40s
 *   │  ├─ setup               0s → 2s   CLI boot until it records the prompt
 *   │  ├─ MCP (supabase)      1s → 31s  one group per HTTP MCP server
 *   │  ├─ task                2s → 38s
 *   │  │  ├─ llm              2s → 4s
 *   │  │  ├─ Skill            4s → 5s
 *   │  │  ├─ llm              5s → 8s
 *   │  │  ├─ Bash             8s → 31s
 *   │  │  └─ llm             31s → 38s
 *   │  └─ teardown           38s → 40s  CLI exit until `agent.run()` returns
 *   └─ passed (score)        40s → 50s  workspace export, checks, judges
 *      └─ gpt-6-sol (llm)    44s → 48s  one per judge call
 *
 * Without a prompt time or a leading non-assistant message there is no setup
 * span, and the first LLM span starts at the run start. Parts without a
 * `requestId` each get their own LLM span. Transcripts without timestamps
 * collapse every span to the run start.
 */
export function logTranscript(
  parent: SpanSink,
  row: Pick<
    PendingRow,
    | 'prompt'
    | 'agentReport'
    | 'checks'
    | 'judgeCalls'
    | 'passed'
    | 'modelId'
    | 'modelProvider'
    | 'transcript'
    | 'mcpTrace'
    | 'toolLabels'
    | 'startTime'
    | 'endTime'
    | 'promptTime'
    | 'agentEndTime'
    | 'scoringEndTime'
  >
): void {
  const execution = parent.startSpan({
    name: 'execution',
    type: 'function',
    startTime: agentStart(row),
  });
  const [first] = row.transcript;
  const promptTime =
    row.promptTime ??
    (first?.type === 'message' && first.role !== 'assistant'
      ? sec(first.ts)
      : undefined);
  const firstTime = sec(row.transcript.find((part) => part.ts)?.ts);
  // The prompt time is on the sandbox clock, so keep it inside the run.
  const setupEnd =
    promptTime === undefined
      ? undefined
      : Math.min(
          Math.max(row.startTime ?? promptTime, promptTime),
          firstTime ?? Infinity
        );
  if (row.startTime !== undefined && setupEnd !== undefined) {
    const setup = execution.startSpan({
      name: 'setup',
      type: 'task',
      startTime: row.startTime,
    });
    setup.end({ endTime: setupEnd });
  }
  const mcpEnd = logMcpTrace(execution, row.mcpTrace);
  const taskStart = setupEnd ?? row.startTime;
  const task = execution.startSpan({
    name: 'task',
    type: 'task',
    startTime: taskStart,
  });
  task.log({ input: row.prompt, output: row.agentReport });
  let latestTime = taskStart;
  // A backgrounded command can end after later requests, so each request
  // starts at the latest edge before it.
  const edges = taskStart === undefined ? [] : [taskStart];
  const mark = (time: number | undefined) => {
    if (time !== undefined) {
      edges.push(time);
    }
    latestTime = latest(latestTime, time);
  };
  let toolIndex = 0;
  // Seeded with the prompt, which the transcript omits.
  const history: Record<string, unknown>[] = row.prompt
    ? [{ role: 'user', content: row.prompt }]
    : [];
  let trailingUser: Record<string, unknown>[] = [];
  interface Request {
    id?: string;
    span: SpanSink;
    endTime?: number;
    inputLength: number;
    message: { role: 'assistant'; content: string; tool_calls?: unknown[] };
    usage?: z.infer<typeof requestUsageSchema>;
  }
  const requests: Request[] = [];

  const requestFor = (part: TranscriptPart, at: number | undefined) => {
    const id = part.requestId;
    const open = id ? requests.find((r) => r.id === id) : undefined;
    if (open) {
      open.endTime = latest(open.endTime, at);
      open.usage ??= part.usage;
      return open;
    }
    const before = at === undefined ? [] : edges.filter((edge) => edge <= at);
    const startTime = before.length ? Math.max(...before) : (at ?? latestTime);
    const request: Request = {
      id,
      span: task.startSpan({
        name: row.modelId ?? 'assistant',
        type: 'llm',
        startTime,
      }),
      endTime: at,
      inputLength: history.length,
      message: { role: 'assistant', content: '' },
      usage: part.usage,
    };
    history.push(request.message);
    trailingUser = [];
    requests.push(request);
    return request;
  };

  for (const part of row.transcript) {
    const at = sec(part.ts) ?? latestTime;
    if (part.type === 'message') {
      if (part.role === 'user') {
        const message = { role: 'user', content: part.content };
        history.push(message);
        trailingUser.push(message);
      } else if (part.role === 'system') {
        const span = task.startSpan({
          name: 'system',
          type: 'task',
          startTime: at,
        });
        span.log({ output: part.content });
        span.end({ endTime: at });
      } else {
        const { message } = requestFor(part, at);
        message.content = message.content
          ? `${message.content}\n${part.content}`
          : part.content;
      }
      mark(at);
      continue;
    }
    if (part.requestId) {
      const { message } = requestFor(part, at);
      message.tool_calls = [
        ...(message.tool_calls ?? []),
        {
          id: part.id,
          type: 'function',
          function: { name: part.name, arguments: JSON.stringify(part.input) },
        },
      ];
      history.push({
        role: 'tool',
        tool_call_id: part.id,
        content: part.error ?? part.output ?? null,
      });
    }
    const label = row.toolLabels[toolIndex++];
    const endTime = sec(part.resultTs) ?? at;
    mark(at);
    mark(endTime);
    const span = task.startSpan({
      name: label ? `${part.name}: ${label}` : part.name,
      type: 'tool',
      startTime: at,
    });
    span.log({
      input: part.input,
      // The span name adds a label, so keep the raw name filterable.
      // https://github.com/braintrustdata/braintrust-spec/blob/b068e39112e081e45b6070e035877f1e2e83f9b7/skills/instrumentation-spec/references/features/skill-load-metadata.md
      metadata: {
        tool_name: part.name,
        ...(part.cwd ? { cwd: part.cwd } : {}),
      },
      ...(part.output !== undefined ? { output: part.output } : {}),
      ...(part.error ? { error: part.error } : {}),
    });
    span.end({ endTime });
  }

  for (const { span, endTime, inputLength, message, usage } of requests) {
    span.log({
      input: history.slice(0, inputLength),
      output: [message],
      ...(usage
        ? { metrics: tokenMetrics([{ model: row.modelId ?? '', ...usage }]) }
        : {}),
      metadata: { model: row.modelId, provider: row.modelProvider },
    });
    span.end({ endTime });
  }

  // Preserve a trailing user message with no assistant response.
  if (trailingUser.length) {
    const span = task.startSpan({
      name: 'user',
      type: 'task',
      startTime: latestTime,
    });
    span.log({ output: trailingUser });
    span.end({ endTime: latestTime });
  }
  task.end({ endTime: latestTime });

  const agentEnd = latest(latest(latestTime, row.agentEndTime), mcpEnd);
  if (row.agentEndTime !== undefined) {
    const teardown = execution.startSpan({
      name: 'teardown',
      type: 'task',
      startTime: latestTime,
    });
    teardown.end({ endTime: agentEnd });
  }
  execution.end({ endTime: agentEnd });
  const scoreStart =
    row.agentEndTime === undefined ? latest(row.endTime, agentEnd) : agentEnd;
  // `purpose: 'scorer'` keeps judge cost out of Braintrust's preset cost charts.
  // https://braintrust.dev/docs/kb/total-llm-cost-preset-requirements#what-is-happening
  const scorer = parent.startSpan({
    name: 'passed',
    type: 'score',
    spanAttributes: { purpose: 'scorer' },
    startTime: scoreStart,
  });
  scorer.log({
    output: row.checks,
    scores: { passed: row.passed ? 1 : 0 },
  });
  for (const call of row.judgeCalls) {
    const span = scorer.startSpan({
      name: call.model,
      type: 'llm',
      spanAttributes: { purpose: 'scorer' },
      startTime: call.startedAt / 1000,
    });
    span.log({
      input: [
        { role: 'system', content: call.system },
        { role: 'user', content: call.prompt },
      ],
      output: call.output,
      metrics: judgeMetrics(call.usage),
      metadata: { model: call.model, provider: call.provider },
    });
    span.end({ endTime: (call.startedAt + call.durationMs) / 1000 });
  }
  scorer.end({ endTime: latest(scoreStart, row.scoringEndTime) });
}

function sec(ms: number | undefined) {
  return ms ? ms / 1000 : undefined;
}

function latest(a: number | undefined, b: number | undefined) {
  return a === undefined || b === undefined ? (a ?? b) : Math.max(a, b);
}

async function main() {
  const projectId = process.env.BRAINTRUST_PROJECT_ID;
  if (!DRY && (!projectId || !process.env.BRAINTRUST_API_KEY)) {
    console.warn(
      '⚠️  BRAINTRUST_API_KEY / BRAINTRUST_PROJECT_ID unset — skipping upload.'
    );
    return;
  }

  const experimentMetadata = await loadExperimentMetadata();
  const info = repoInfo();
  // Distinguishes repeated runs on the same branch.
  const runId = randomUUID();
  // Shared so every experiment in one upload carries the same time.
  const stamp = utcStamp(new Date());

  const braintrust = DRY ? undefined : await import('braintrust');
  let state: BraintrustState | undefined;
  let publishError: { cause: unknown } | undefined;
  const onFlushError = (cause: unknown) => {
    publishError ??= { cause };
  };
  let matched = false;
  let runUrl: string | undefined;
  const failedExperiments: string[] = [];
  // https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-commands#adding-a-job-summary
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;

  for await (const { experiment, suite, rows } of collectGroups(
    experimentMetadata
  )) {
    matched = true;
    if (!braintrust) {
      const evals = new Set(rows.map((row) => row.evalId)).size;
      console.log(
        `${suite}: ${experiment}: ${rows.length} row(s), ${evals} eval(s)`
      );
      continue;
    }

    state ??= await braintrust.loginToState({
      disableSpanCache: true,
      onFlushError,
    });
    const meta = experimentMetadata.get(`${suite}/${experiment}`);
    const bt = braintrust.init({
      state,
      setCurrent: false,
      projectId,
      experiment: experimentName(experiment, suite, info?.commit, stamp),
      repoInfo: info,
      metadata: {
        agent: meta?.display.agent,
        model_provider: meta?.display.modelProvider,
        model_id: meta?.display.modelId,
        reasoning_effort: meta?.display.reasoningEffort,
        experiment,
        suite,
        skills: meta?.skills,
        ...(EXPECTED_RUNS === undefined
          ? {}
          : { expected_runs: EXPECTED_RUNS }),
        run_id: runId,
        // Duplicated from repo_info because grouping only reads metadata.
        ...(info?.branch ? { branch: info.branch } : {}),
        ...prUrl(),
        ...ciRunUrl(),
        ...ciRunCreatedAt(),
        ...scheduleName(),
      },
    });

    for (const row of rows) {
      const startTime = agentStart(row);
      const root = bt.startSpan({
        name: row.evalId,
        type: 'eval',
        ...(startTime ? { startTime } : {}),
      });
      root.log({
        input: row.prompt,
        output: row.agentReport,
        scores: { passed: row.passed ? 1 : 0 },
        metadata: {
          ...row.metadata,
          ...(row.sessionArchivePath
            ? {
                session_archive: new braintrust.Attachment({
                  state,
                  data: row.sessionArchivePath,
                  filename: 'session-archive.tar.gz',
                  contentType: 'application/gzip',
                }),
              }
            : {}),
        },
        ...(Object.keys(row.metrics).length ? { metrics: row.metrics } : {}),
      });
      logTranscript(root, row);
      root.end(row.endTime ? { endTime: row.endTime } : undefined);
    }

    await bt.flush();
    if (publishError) {
      const key = `${suite}/${experiment}`;
      console.error(`❌ ${key}:`, publishError.cause);
      failedExperiments.push(key);
      publishError = undefined;
      continue;
    }
    const summary = await bt.summarize({ summarizeScores: false });
    console.log(`✅ ${summary.experimentName} → ${summary.experimentUrl}`);
    if (!summary.experimentUrl) {
      continue;
    }
    if (!runUrl) {
      runUrl = runViewUrl(summary.experimentUrl, runId);
      console.log(`🔗 Braintrust run → ${runUrl}`);
      if (summaryPath) {
        // Manual runs get PR_URLS from eval-refresh.yml's branch lookup.
        const { pr_url } = prUrl();
        const prUrls = pr_url
          ? [pr_url]
          : (process.env.PR_URLS?.split(' ').filter(Boolean) ?? []);
        const lines = [
          ...relatedPrLines(prUrls),
          `**Braintrust experiments:** [(view all)](${runUrl})`,
          '',
          '',
        ];
        await appendFile(summaryPath, lines.join('\n'));
      }
    }
    if (summaryPath) {
      await appendFile(
        summaryPath,
        `- [${summary.experimentName}](${summary.experimentUrl})\n`
      );
    }
  }

  if (!matched) {
    console.log('No matching results to upload.');
  }
  if (failedExperiments.length) {
    throw new Error(
      `Failed to upload to Braintrust: ${failedExperiments.join(', ')}`
    );
  }
}

// Keep imports inert in tests. Compares full paths, since matching only the
// basename fires for any entry point whose name ends the same way.
if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  await main();
}
