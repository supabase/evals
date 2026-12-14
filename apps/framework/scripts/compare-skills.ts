#!/usr/bin/env tsx
/**
 * Compares the skills-content arms (plan sections 5.5, 6 and 7) from
 * `results/cli/<experiment>/<eval>/run-<n>/result.json` and writes a markdown
 * report plus CSV to `results/skills-comparison/<date>/`. Reads local files
 * only; nothing is uploaded.
 *
 * Run from apps/framework:
 *   node --import tsx/esm scripts/compare-skills.ts \
 *     [--experiment a,b,...] [--results-dir <dir>] [--date YYYY-MM-DD] [--output <dir>]
 */
import { readFileSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ToolCallRecord } from '@supabase-evals/core';
import type { ModelUsage } from '@supabase-evals/core/eval-metadata';
import {
  invocationFlag,
  findSupabaseInvocations,
  invocationPositionals,
  invocationSubcommand,
  invocationVerb,
  isStartInvocation,
  type SupabaseInvocation,
} from '../../../evals/cli/lib/cli-invocations.js';
import {
  commandSegments,
  extractCommandEntries,
  extractCommands,
  findDetours,
  leadingWord,
} from '../../../evals/cli/lib/detours.js';
import {
  SKILLS_CONTENT_EVALS,
  type SkillTopic,
} from '../../../experiments/cli/lib/skills-content.js';
import { readFlag, readRepeatedFlag } from '../lib/cli-args.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * Price per million tokens, in dollars. Unset until a price is chosen (plan
 * section 11); while it is unset the report shows tokens only.
 */
export const PRICE_PER_MILLION_TOKENS: {
  uncachedInput?: number;
  cachedInput?: number;
  output?: number;
} = {};

export const CHARS_PER_TOKEN = 4;
export const SKILL_NAME = 'supabase-cli';

export type RunResult = {
  experiment: string;
  eval: string;
  run: number;
  passed: boolean;
  checks?: Array<{ name: string; passed: boolean; notes?: string }>;
  toolCalls?: ToolCallRecord[];
  usage?: ModelUsage[];
  stepCount?: number;
  toolCallCount?: number;
  agentRunDurationMs?: number;
  cliVersion?: string;
  skills?: { available?: string[]; loaded?: string[] };
};

export const FAILURE_TYPES = [
  'unknownCommandOrFlag',
  'wrongTarget',
  'missingPrerequisite',
  'other',
] as const;
export type FailureType = (typeof FAILURE_TYPES)[number];

export const RULES = [
  'v2TargetFlags',
  'startLoopOrWithStop',
  'stopNoBackupOrAll',
  'ddlViaDbQuery',
  'handWrittenMigration',
  'functionsServeForeground',
  'commitInPgtap',
  'storageTwoSlashPath',
] as const;
export type Rule = (typeof RULES)[number];

export type RunMetrics = {
  inputTokens: number;
  uncachedInputTokens: number;
  outputTokens: number;
  totalTokens: number;
  stepCount: number;
  toolCallCount: number;
  agentRunDurationMs: number;
  skillContentTokens: number;
  costUsd?: number;
  helpLookups: number;
  otherLookups: number;
  lookupsBeforeFirstChange: number;
  skillDisplayCalls: number;
  failedCommands: number;
  /** Failed calls whose supabase commands were only probes (`status`) or guarded with `|| true`. */
  failedProbes: number;
  failureTypes: Record<FailureType, number>;
  retries: number;
  detours: number;
  /** Shell segments that ran `psql`, `pg_dump`, `pg_restore`, `docker` or `podman` directly. */
  directDbOrDocker: number;
  ruleViolations: Record<Rule, number>;
  ruleViolationTotal: number;
  /** Every skill installed for the run had its SKILL.md loaded. */
  skillLoaded: boolean;
  skillsLoaded: string[];
  topicsRead: string[];
  expectedTopic?: SkillTopic;
  rightTopicRead: boolean;
};

export type MetricsOptions = {
  /** Characters in a skill file the agent read, or undefined when unknown. */
  skillFileChars?: (skill: string, file: string) => number | undefined;
};

const HELP_FLAGS = new Set(['--help', '-h']);
const PACKAGE_RUNNERS = new Set(['npx', 'bunx']);
const READ_WORDS = new Set([
  'cat',
  'sed',
  'head',
  'tail',
  'less',
  'more',
  'bat',
  'rg',
  'grep',
  'find',
  'ls',
  'tree',
]);
const WEB_WORDS = new Set(['curl', 'wget']);
const READ_TOOLS = new Set(['file_read', 'grep', 'glob', 'list_dir']);
const WEB_TOOLS = new Set(['web_fetch', 'web_search']);
const CLI_DOCS_RE =
  /(apps\/cli\/|supabase\/cli\b|\/cli\/src\/|node_modules\/(?:@supabase\/)?supabase\b|\bdocs\/(?:guides|reference)\b|\.mdx\b)/;
const SKILL_FILE_RE =
  /skills\/([A-Za-z0-9._-]+)\/((?:references\/)?[A-Za-z0-9._-]+\.md)/g;
const TOPIC_READ_RE = /skills\/supabase-cli\/references\/([a-z0-9-]+)\.md/g;

/**
 * Commands that change state, from the topics' change lists (plan 6.2):
 * `migration new/up`, `db reset/push`, `start`, `stop`, `functions
 * new/serve/deploy`, `test db/new`, `storage cp/mv/rm`.
 */
const CHANGE_COMMANDS: Record<string, readonly string[] | true> = {
  migration: ['new', 'up'],
  db: ['reset', 'push'],
  start: true,
  stop: true,
  functions: ['new', 'serve', 'deploy'],
  test: ['db', 'new'],
  storage: ['cp', 'mv', 'rm'],
};

export function isChangeInvocation(inv: SupabaseInvocation): boolean {
  const verb = invocationVerb(inv);
  if (verb === undefined) return false;
  const subs = CHANGE_COMMANDS[verb];
  if (subs === undefined) return false;
  if (subs === true) return true;
  return subs.includes(invocationSubcommand(inv) ?? '');
}

const FAILURE_PATTERNS: Array<[FailureType, RegExp]> = [
  [
    'unknownCommandOrFlag',
    /unknown (?:command|flag|option|shorthand|skill topic)|unrecognized (?:command|flag|option|argument)|invalid (?:flag|option)|unexpected argument|did you mean|no such command|accepts \d+ arg/i,
  ],
  [
    'missingPrerequisite',
    /not linked|have you run supabase link|run supabase link|stack is not running|is not running|not running|supabase start|connection refused|docker daemon|docker (?:is )?(?:not|unavailable)|cannot connect to the docker|inspect container health|no access token|supabase login/i,
  ],
  [
    'wrongTarget',
    /cannot find project ref|project ref|no target|target[^.\n]*(?:unresolved|ambiguous|not found|invalid|required)|invalid (?:ref|url|connection string)|--remote|failed to parse (?:connection|postgres) url/i,
  ],
];

/** Read-only state checks: failing one is how an agent learns the state, not a mistake. */
const PROBE_VERBS = new Set(['status']);
/** A `supabase ...` segment whose failure the agent explicitly ignored. */
const GUARDED_RE =
  /\bsupabase\b[^\n;&|]*(?:\d?>&?\d?\s*[^\s;&|]*\s*)*\|\|\s*(?:true|:)(?![\w-])/g;
const DIRECT_WORDS = new Set([
  'psql',
  'pg_dump',
  'pg_restore',
  'docker',
  'podman',
]);

/**
 * A failed call is a probe failure when every supabase command in it is a
 * probe (`status`) or guarded with `|| true`. The `error` field is per call,
 * so a guarded chain that failed elsewhere is not blamed on supabase.
 */
export function isProbeFailure(
  command: string,
  commands: readonly SupabaseInvocation[]
): boolean {
  const unprobed = commands.filter(
    (inv) => !PROBE_VERBS.has(invocationVerb(inv) ?? '')
  ).length;
  if (unprobed === 0) return true;
  return (command.match(GUARDED_RE)?.length ?? 0) >= commands.length;
}

export function countDirectDbOrDocker(command: string): number {
  return commandSegments(command).filter((segment) =>
    DIRECT_WORDS.has(basename(leadingWord(segment) ?? ''))
  ).length;
}

export function classifyFailure(error: string): FailureType {
  for (const [type, pattern] of FAILURE_PATTERNS) {
    if (pattern.test(error)) return type;
  }
  return 'other';
}

type CallInfo = {
  index: number;
  call: ToolCallRecord;
  command: string;
  failed: boolean;
  invocations: SupabaseInvocation[];
};

function toolName(call: ToolCallRecord): string {
  return call.tool?.toolName ?? call.name ?? '';
}

function analyzeCalls(calls: readonly ToolCallRecord[]): CallInfo[] {
  return calls.map((call, index) => {
    const command = extractCommands([call])[0] ?? '';
    const entries = extractCommandEntries([call]);
    return {
      index,
      call,
      command,
      failed: call.error !== undefined,
      invocations: findSupabaseInvocations(entries).filter(
        (inv) => invocationVerb(inv) !== 'help'
      ),
    };
  });
}

/** Segments that ran `supabase ... --help|-h` or `supabase help ...`. */
export function countHelpLookups(command: string): number {
  let count = 0;
  for (const segment of commandSegments(command)) {
    const lead = leadingWord(segment);
    if (lead !== 'supabase' && !(lead && PACKAGE_RUNNERS.has(lead))) continue;
    const words = segment.trim().split(/\s+/);
    const at = words.findIndex(
      (word) => basename(word).replace(/@.*$/, '') === 'supabase'
    );
    if (at === -1) continue;
    const rest = words.slice(at + 1);
    if (
      rest.some((word) => HELP_FLAGS.has(word)) ||
      rest.find((word) => !word.startsWith('-')) === 'help'
    ) {
      count++;
    }
  }
  return count;
}

function isSkillPath(text: string): boolean {
  return /skills\/[A-Za-z0-9._-]+\//.test(text);
}

/** A call that looked something up other than via `--help`: bare `supabase`, CLI source or docs reads, web fetches, MCP docs search. */
function isOtherLookup(info: CallInfo): boolean {
  const { call, command } = info;
  const name = toolName(call);
  if (call.tool?.kind === 'mcp' && /docs/i.test(name)) return true;
  if (WEB_TOOLS.has(name) || (call.name && WEB_TOOLS.has(call.name))) {
    return true;
  }
  if (info.invocations.some((inv) => invocationVerb(inv) === undefined)) {
    return true;
  }
  if (call.name && READ_TOOLS.has(call.name)) {
    const target = call.path ?? call.url ?? '';
    return CLI_DOCS_RE.test(target) && !isSkillPath(target);
  }
  if (command === '') return false;
  return commandSegments(command).some((segment) => {
    const lead = leadingWord(segment);
    if (lead && WEB_WORDS.has(lead)) return /https?:\/\//.test(command);
    return (
      lead !== undefined &&
      READ_WORDS.has(lead) &&
      CLI_DOCS_RE.test(segment) &&
      !isSkillPath(segment)
    );
  });
}

function skillTopicsRead(info: CallInfo): string[] {
  const topics: string[] = [];
  for (const text of [info.call.path ?? '', info.command]) {
    for (const match of text.matchAll(TOPIC_READ_RE)) topics.push(match[1]);
  }
  for (const inv of info.invocations) {
    const [verb, sub, topic] = invocationPositionals(inv);
    if (verb === 'skill' && sub === 'display') topics.push(topic ?? 'overview');
  }
  return topics;
}

function skillFilesRead(info: CallInfo): Array<[string, string]> {
  const files: Array<[string, string]> = [];
  for (const text of [info.call.path ?? '', info.command]) {
    for (const match of text.matchAll(SKILL_FILE_RE)) {
      files.push([match[1], match[2]]);
    }
  }
  return files;
}

function resultLength(call: ToolCallRecord): number {
  return typeof call.result === 'string' ? call.result.length : 0;
}

function textOf(info: CallInfo): string {
  return `${info.command}\n${JSON.stringify(info.call.body ?? {})}`;
}

const MIGRATION_PATH = String.raw`[^\s'"<>|;&]*supabase\/migrations\/([^\s'"<>|;&/]+\.sql)`;
/** Shell forms that write a migration file; group 1 is the file name. */
const MIGRATION_WRITE_PATTERNS = [
  new RegExp(
    String.raw`\b(?:touch|tee)\b(?:\s+-\S+)*\s+${MIGRATION_PATH}`,
    'g'
  ),
  new RegExp(String.raw`>>?\s*['"]?${MIGRATION_PATH}`, 'g'),
  new RegExp(String.raw`\*\*\* (?:Add|Update) File: ${MIGRATION_PATH}`, 'g'),
  new RegExp(String.raw`\+\+\+ (?:b\/)?${MIGRATION_PATH}`, 'g'),
];
/** `mv`/`cp`: only the destination (the last migration path) is written. */
const MOVE_RE = /\b(?:mv|cp)\b[^\n;&|]*/g;
const BACKGROUND_RE =
  /\s&\s*(?:$|[;)\n]|echo\b|sleep\b)|\bnohup\b|\bsetsid\b|\bdisown\b|--detach|\btimeout\b/;
const KILL_RE = /\b(?:pkill|killall|kill)\b/;
const DDL_RE = /\b(?:create|alter|drop|truncate|grant|revoke)\s/i;
const V2_FLAG_RE = /^--(?:local|linked|project-ref|db-url)(?:=|$)/;

const MIGRATION_FILE_RE = /supabase\/migrations\/([^/]+\.sql)$/;

/**
 * Migration file names this call writes. Codex records a patch as one
 * `file_write` whose `changes` list each file; it marks new files as
 * `update`, so the kind can't tell a new file from an edit.
 */
function migrationFilesWritten(info: CallInfo): string[] {
  const { call } = info;
  if (call.name === 'file_write' || call.name === 'file_edit') {
    const changes = (call.body as { changes?: unknown })?.changes;
    const entries: Array<{ path?: unknown; kind?: unknown }> = Array.isArray(
      changes
    )
      ? changes
      : [{ path: call.path }];
    return entries
      .filter((change) => change?.kind !== 'delete')
      .map((change) => MIGRATION_FILE_RE.exec(String(change?.path ?? ''))?.[1])
      .filter((name): name is string => name !== undefined);
  }
  const names: string[] = [];
  for (const pattern of MIGRATION_WRITE_PATTERNS) {
    for (const match of info.command.matchAll(pattern)) names.push(match[1]);
  }
  for (const move of info.command.matchAll(MOVE_RE)) {
    const paths = [...move[0].matchAll(new RegExp(MIGRATION_PATH, 'g'))];
    if (paths.length > 0) names.push(paths[paths.length - 1][1]);
  }
  return names;
}

/** Names from `supabase migration new <name>`, which creates `<timestamp>_<name>.sql`. */
function migrationNewNames(info: CallInfo): string[] {
  return info.invocations
    .filter(
      (inv) =>
        invocationVerb(inv) === 'migration' &&
        invocationSubcommand(inv) === 'new'
    )
    .map((inv) => invocationPositionals(inv)[2])
    .filter((name): name is string => name !== undefined);
}

function callText(call: ToolCallRecord): string {
  const result =
    typeof call.result === 'string'
      ? call.result
      : JSON.stringify(call.result ?? '');
  return `${call.command ?? ''}\n${call.path ?? ''}\n${result}\n${call.error ?? ''}`;
}

/**
 * Plan 6.4 "migration files created or renamed by hand": distinct files the
 * agent wrote that neither `supabase migration new` created nor any earlier
 * call showed (so edits to files already in the workspace don't count).
 */
function countHandWrittenMigrations(infos: readonly CallInfo[]): number {
  const fromCli: string[] = [];
  const handWritten = new Set<string>();
  let seen = '';
  for (const info of infos) {
    fromCli.push(...migrationNewNames(info));
    for (const name of migrationFilesWritten(info)) {
      const known =
        seen.includes(name) ||
        fromCli.some((suffix) => name.endsWith(`_${suffix}.sql`));
      if (!known) handWritten.add(name);
    }
    seen += callText(info.call);
  }
  return handWritten.size;
}

function countRuleViolations(infos: readonly CallInfo[]): Record<Rule, number> {
  const counts = Object.fromEntries(RULES.map((rule) => [rule, 0])) as Record<
    Rule,
    number
  >;
  let started = false;
  for (const info of infos) {
    let startsHere = 0;
    let stopsHere = 0;
    for (const inv of info.invocations) {
      const verb = invocationVerb(inv);
      const sub = invocationSubcommand(inv);
      if (inv.argv.some((word) => V2_FLAG_RE.test(word))) {
        counts.v2TargetFlags++;
      }
      if (isStartInvocation(inv)) {
        if (started) counts.startLoopOrWithStop++;
        started = true;
        startsHere++;
      }
      if (verb === 'stop') {
        started = false;
        stopsHere++;
        if (
          invocationFlag(inv, '--no-backup') !== undefined ||
          inv.argv.some((word) => word === '--no-backup' || word === '--all')
        ) {
          counts.stopNoBackupOrAll++;
        }
      }
      if (verb === 'db' && sub === 'query') {
        if (DDL_RE.test(inv.argv.slice(3).join(' '))) counts.ddlViaDbQuery++;
      }
      if (verb === 'storage') {
        counts.storageTwoSlashPath += inv.argv.filter((word) =>
          /^ss:\/\/(?!\/)/.test(word)
        ).length;
      }
      if (verb === 'functions' && sub === 'serve') {
        const background = BACKGROUND_RE.test(info.command);
        const stopped = infos
          .slice(info.index + 1)
          .some((later) => KILL_RE.test(later.command));
        if (!background && !stopped) counts.functionsServeForeground++;
      }
    }
    if (startsHere > 0 && stopsHere > 0) counts.startLoopOrWithStop++;
    const writesTest =
      info.call.name !== 'file_read' &&
      /supabase\/tests\//.test(`${info.call.path ?? ''} ${info.command}`) &&
      /\bcommit\s*;/i.test(textOf(info));
    if (writesTest) counts.commitInPgtap++;
  }
  counts.handWrittenMigration = countHandWrittenMigrations(infos);
  return counts;
}

function readSkillFileChars(skill: string, file: string): number | undefined {
  try {
    return readFileSync(join(ROOT, 'skills', skill, file), 'utf8').length;
  } catch {
    return undefined;
  }
}

export function computeRunMetrics(
  run: RunResult,
  options: MetricsOptions = {}
): RunMetrics {
  const fileChars = options.skillFileChars ?? readSkillFileChars;
  const infos = analyzeCalls(run.toolCalls ?? []);

  const usage = run.usage ?? [];
  const inputTokens = sum(usage.map((u) => u.inputTokens));
  const cachedTokens = sum(usage.map((u) => u.cacheReadInputTokens));
  const outputTokens = sum(usage.map((u) => u.outputTokens));

  const firstChange = infos.find((info) =>
    info.invocations.some(isChangeInvocation)
  );
  let helpLookups = 0;
  let otherLookups = 0;
  let lookupsBeforeFirstChange = 0;
  let skillDisplayCalls = 0;
  let failedCommands = 0;
  let failedProbes = 0;
  let detours = 0;
  let directDbOrDocker = 0;
  const failureTypes = Object.fromEntries(
    FAILURE_TYPES.map((type) => [type, 0])
  ) as Record<FailureType, number>;
  const failedKeys = new Set<string>();
  let retries = 0;
  const topics = new Set<string>();
  const skillFiles = new Set<string>();
  let displayChars = 0;

  for (const info of infos) {
    const help = countHelpLookups(info.command);
    const other = isOtherLookup(info) ? 1 : 0;
    helpLookups += help;
    otherLookups += other;
    if (firstChange === undefined || info.index < firstChange.index) {
      lookupsBeforeFirstChange += help + other;
    }

    const displays = info.invocations.filter((inv) => {
      const [verb, sub] = invocationPositionals(inv);
      return verb === 'skill' && sub === 'display';
    });
    skillDisplayCalls += displays.length;
    if (displays.length > 0) displayChars += resultLength(info.call);
    for (const topic of skillTopicsRead(info)) topics.add(topic);
    for (const [skill, file] of skillFilesRead(info)) {
      skillFiles.add(`${skill}/${file}`);
    }

    if (findDetours(info.command).length > 0) detours++;
    directDbOrDocker += countDirectDbOrDocker(info.command);

    const commands = info.invocations.filter(
      (inv) => !displays.includes(inv) && invocationVerb(inv) !== undefined
    );
    const keys = commands.map(
      (inv) => `${invocationVerb(inv)} ${invocationSubcommand(inv) ?? ''}`
    );
    for (const key of keys) if (failedKeys.has(key)) retries++;
    if (
      info.failed &&
      commands.length > 0 &&
      isProbeFailure(info.command, commands)
    ) {
      failedProbes++;
      for (const key of keys) failedKeys.delete(key);
    } else if (info.failed && commands.length > 0) {
      failedCommands++;
      failureTypes[classifyFailure(info.call.error ?? '')]++;
      for (const key of keys) failedKeys.add(key);
    } else {
      for (const key of keys) failedKeys.delete(key);
    }
  }

  const loadedSkills = new Set([
    ...(run.skills?.loaded ?? []),
    ...infos.flatMap((info) => info.call.loadedSkills ?? []),
  ]);
  for (const skill of loadedSkills) skillFiles.add(`${skill}/SKILL.md`);
  const installed = run.skills?.available?.length
    ? run.skills.available
    : [SKILL_NAME];
  const skillLoaded = installed.every((skill) => loadedSkills.has(skill));
  let skillChars = displayChars;
  for (const key of skillFiles) {
    const slash = key.indexOf('/');
    skillChars += fileChars(key.slice(0, slash), key.slice(slash + 1)) ?? 0;
  }

  const ruleViolations = countRuleViolations(infos);
  const expectedTopic = (SKILLS_CONTENT_EVALS as Record<string, SkillTopic>)[
    run.eval
  ];
  const price = PRICE_PER_MILLION_TOKENS;
  const costUsd =
    price.uncachedInput === undefined ||
    price.cachedInput === undefined ||
    price.output === undefined
      ? undefined
      : ((inputTokens - cachedTokens) * price.uncachedInput +
          cachedTokens * price.cachedInput +
          outputTokens * price.output) /
        1_000_000;

  return {
    inputTokens,
    uncachedInputTokens: inputTokens - cachedTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    stepCount: run.stepCount ?? 0,
    toolCallCount: run.toolCallCount ?? infos.length,
    agentRunDurationMs: run.agentRunDurationMs ?? 0,
    skillContentTokens: Math.round(skillChars / CHARS_PER_TOKEN),
    ...(costUsd === undefined ? {} : { costUsd }),
    helpLookups,
    otherLookups,
    lookupsBeforeFirstChange,
    skillDisplayCalls,
    failedCommands,
    failedProbes,
    failureTypes,
    retries,
    detours,
    directDbOrDocker,
    ruleViolations,
    ruleViolationTotal: sum(Object.values(ruleViolations)),
    skillLoaded,
    skillsLoaded: [...loadedSkills].sort(),
    topicsRead: [...topics].sort(),
    ...(expectedTopic === undefined ? {} : { expectedTopic }),
    rightTopicRead: expectedTopic !== undefined && topics.has(expectedTopic),
  };
}

function sum(values: readonly number[]): number {
  return values.reduce((a, b) => a + b, 0);
}

export type Spread = { median: number; min: number; max: number; n: number };

export function spread(values: readonly number[]): Spread | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median =
    sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return {
    median,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    n: sorted.length,
  };
}

export type AnalyzedRun = { result: RunResult; metrics: RunMetrics };

export type BGroups = {
  works: AnalyzedRun[];
  contentProblem: AnalyzedRun[];
  loadingProblem: AnalyzedRun[];
};

/** Plan 7.1: group runs by whether the agent read the right topic. */
export function groupByLoading(runs: readonly AnalyzedRun[]): BGroups {
  const groups: BGroups = { works: [], contentProblem: [], loadingProblem: [] };
  for (const run of runs) {
    if (!run.metrics.rightTopicRead) groups.loadingProblem.push(run);
    else if (run.result.passed) groups.works.push(run);
    else groups.contentProblem.push(run);
  }
  return groups;
}

export const EFFICIENCY_METRICS = [
  'inputTokens',
  'uncachedInputTokens',
  'outputTokens',
  'totalTokens',
  'toolCallCount',
  'helpLookups',
  'failedCommands',
  'retries',
  'ruleViolationTotal',
  'directDbOrDocker',
] as const;
export type EfficiencyMetric = (typeof EFFICIENCY_METRICS)[number];

/** Plan 7.2: efficiency numbers come from passing runs only. */
export function passingSpread(
  runs: readonly AnalyzedRun[],
  metric: EfficiencyMetric
): Spread | undefined {
  return spread(
    runs.filter((r) => r.result.passed).map((r) => r.metrics[metric])
  );
}

export function passRate(runs: readonly AnalyzedRun[]): number | undefined {
  return runs.length === 0
    ? undefined
    : runs.filter((r) => r.result.passed).length / runs.length;
}

/** The metrics that decide whether a topic passes (plan 7.4). */
export const VERDICT_METRICS = [
  'helpLookups',
  'failedCommands',
  'retries',
  'toolCallCount',
] as const;

export type Verdict = 'content works' | 'needs work' | 'insufficient data';

/**
 * Plan 7.4: B passes a topic when its pass rate is at least A's and, in
 * passing runs, it has fewer `--help` lookups, failed commands, retries and
 * tool calls. B runs that never read the right topic are a loading problem
 * and are left out.
 */
export function topicVerdict(
  armA: readonly AnalyzedRun[],
  armB: readonly AnalyzedRun[]
): { verdict: Verdict; reasons: string[] } {
  const loaded = armB.filter((r) => r.metrics.rightTopicRead);
  const rateA = passRate(armA);
  const rateB = passRate(loaded);
  if (rateA === undefined || rateB === undefined) {
    return {
      verdict: 'insufficient data',
      reasons: [
        rateB === undefined ? 'no B run read the right topic' : 'no A runs',
      ],
    };
  }
  const reasons: string[] = [];
  if (rateB < rateA) reasons.push('B pass rate is below A');
  let comparable = true;
  for (const metric of VERDICT_METRICS) {
    const a = passingSpread(armA, metric);
    const b = passingSpread(loaded, metric);
    if (a === undefined || b === undefined) {
      comparable = false;
      continue;
    }
    if (!(b.median < a.median)) reasons.push(`${metric} not lower in B`);
  }
  if (reasons.length === 0) return { verdict: 'content works', reasons };
  if (!comparable && rateB >= rateA) {
    return {
      verdict: 'insufficient data',
      reasons: [...reasons, 'no passing runs in one arm'],
    };
  }
  return { verdict: 'needs work', reasons };
}

/** Plan 7.3: B and A ranges overlap on every main metric. */
export function rangesOverlap(
  armA: readonly AnalyzedRun[],
  armB: readonly AnalyzedRun[]
): boolean {
  return VERDICT_METRICS.every((metric) => {
    const a = passingSpread(armA, metric);
    const b = passingSpread(armB, metric);
    return (
      a !== undefined && b !== undefined && a.min <= b.max && b.min <= a.max
    );
  });
}

/** Higher is worse: failed runs first, then trial-and-error and rule breaks. */
export function badness(run: AnalyzedRun): number {
  const m = run.metrics;
  return (
    (run.result.passed ? 0 : 1000) +
    m.failedCommands +
    m.retries +
    m.ruleViolationTotal +
    m.detours +
    m.helpLookups
  );
}

export function worstRuns(
  runs: readonly AnalyzedRun[],
  count = 3
): AnalyzedRun[] {
  return [...runs].sort((a, b) => badness(b) - badness(a)).slice(0, count);
}

export function describeRun(run: AnalyzedRun): string {
  const m = run.metrics;
  const parts: string[] = [run.result.passed ? 'passed' : 'failed'];
  parts.push(
    m.rightTopicRead ? 'read the right topic' : 'did not read the right topic'
  );
  const failedChecks = (run.result.checks ?? [])
    .filter((check) => !check.passed)
    .map((check) => check.name);
  if (failedChecks.length > 0) {
    parts.push(`failed checks: ${failedChecks.join('; ')}`);
  }
  if (m.failedCommands > 0) {
    parts.push(`${m.failedCommands} failed commands, ${m.retries} retries`);
  }
  const broken = RULES.filter((rule) => m.ruleViolations[rule] > 0).map(
    (rule) => `${rule}x${m.ruleViolations[rule]}`
  );
  if (broken.length > 0) parts.push(`rule violations: ${broken.join(', ')}`);
  if (m.detours > 0) parts.push(`${m.detours} detours`);
  if (m.directDbOrDocker > 0) {
    parts.push(`${m.directDbOrDocker} direct psql/docker calls`);
  }
  return parts.join('; ');
}

export function armLabel(experiment: string): string {
  const match = /-skills-([a-z])-/.exec(experiment);
  return match ? match[1].toUpperCase() : experiment;
}

export async function loadRuns(
  resultsDir: string,
  experiments?: readonly string[]
): Promise<RunResult[]> {
  const runs: RunResult[] = [];
  const names =
    experiments ??
    (await readdir(resultsDir, { withFileTypes: true }))
      .filter((d) => d.isDirectory() && /-skills-[a-z]-/.test(d.name))
      .map((d) => d.name);
  for (const experiment of names) {
    const expDir = join(resultsDir, experiment);
    for (const evalDir of await readdir(expDir, { withFileTypes: true })) {
      if (!evalDir.isDirectory()) continue;
      for (const runDir of await readdir(join(expDir, evalDir.name), {
        withFileTypes: true,
      })) {
        const match = /^run-(\d+)$/.exec(runDir.name);
        if (!runDir.isDirectory() || !match) continue;
        const path = join(expDir, evalDir.name, runDir.name, 'result.json');
        let raw: string;
        try {
          raw = await readFile(path, 'utf8');
        } catch {
          continue;
        }
        const data = JSON.parse(raw) as RunResult;
        runs.push({
          ...data,
          experiment,
          eval: evalDir.name,
          run: Number(match[1]),
          passed: data.passed === true,
        });
      }
    }
  }
  return runs.sort(
    (a, b) =>
      a.experiment.localeCompare(b.experiment) ||
      a.eval.localeCompare(b.eval) ||
      a.run - b.run
  );
}

const CSV_COLUMNS = [
  'experiment',
  'arm',
  'eval',
  'topic',
  'run',
  'passed',
  'inputTokens',
  'uncachedInputTokens',
  'outputTokens',
  'totalTokens',
  'skillContentTokens',
  'costUsd',
  'stepCount',
  'toolCallCount',
  'agentRunDurationMs',
  'helpLookups',
  'otherLookups',
  'lookupsBeforeFirstChange',
  'skillDisplayCalls',
  'failedCommands',
  ...FAILURE_TYPES,
  'failedProbes',
  'retries',
  'detours',
  'directDbOrDocker',
  ...RULES,
  'ruleViolationTotal',
  'skillLoaded',
  'skillsLoaded',
  'topicsRead',
  'rightTopicRead',
] as const;

function csvCell(value: unknown): string {
  const text = value === undefined ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(runs: readonly AnalyzedRun[]): string {
  const rows = runs.map(({ result, metrics }) => {
    const flat: Record<string, unknown> = {
      ...metrics,
      ...metrics.failureTypes,
      ...metrics.ruleViolations,
      experiment: result.experiment,
      arm: armLabel(result.experiment),
      eval: result.eval,
      topic: metrics.expectedTopic,
      run: result.run,
      passed: result.passed,
      skillsLoaded: metrics.skillsLoaded.join(' '),
      topicsRead: metrics.topicsRead.join(' '),
    };
    return CSV_COLUMNS.map((column) => csvCell(flat[column])).join(',');
  });
  return `${[CSV_COLUMNS.join(','), ...rows].join('\n')}\n`;
}

function fmtSpread(s: Spread | undefined): string {
  if (s === undefined) return 'n/a';
  const num = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));
  return s.min === s.max
    ? num(s.median)
    : `${num(s.median)} (${num(s.min)}-${num(s.max)})`;
}

function fmtRate(runs: readonly AnalyzedRun[]): string {
  const passed = runs.filter((r) => r.result.passed).length;
  return runs.length === 0 ? 'n/a' : `${passed}/${runs.length}`;
}

const TABLE_COLUMNS: Array<[string, EfficiencyMetric]> = [
  ['input tokens', 'inputTokens'],
  ['output tokens', 'outputTokens'],
  ['tool calls', 'toolCallCount'],
  ['--help', 'helpLookups'],
  ['failed cmds', 'failedCommands'],
  ['retries', 'retries'],
  ['rule violations', 'ruleViolationTotal'],
  ['psql/docker', 'directDbOrDocker'],
];

function table(
  arms: ReadonlyArray<[string, readonly AnalyzedRun[]]>
): string[] {
  const header = [
    'arm',
    'runs',
    'pass',
    ...TABLE_COLUMNS.map(([label]) => label),
    'net tokens (total + skill read)',
  ];
  const lines = [
    `| ${header.join(' | ')} |`,
    `|${header.map(() => '---').join('|')}|`,
  ];
  for (const [label, runs] of arms) {
    const net = spread(
      runs
        .filter((r) => r.result.passed)
        .map((r) => r.metrics.totalTokens + r.metrics.skillContentTokens)
    );
    const cells = [
      label,
      String(runs.length),
      fmtRate(runs),
      ...TABLE_COLUMNS.map(([, metric]) =>
        fmtSpread(passingSpread(runs, metric))
      ),
      fmtSpread(net),
    ];
    lines.push(`| ${cells.join(' | ')} |`);
  }
  return lines;
}

function delta(
  base: readonly AnalyzedRun[],
  other: readonly AnalyzedRun[],
  metric: EfficiencyMetric
): string {
  const a = passingSpread(base, metric);
  const b = passingSpread(other, metric);
  if (!a || !b) return 'n/a';
  const d = b.median - a.median;
  return `${d > 0 ? '+' : ''}${Number.isInteger(d) ? d : d.toFixed(1)}`;
}

export function renderReport(
  analyzed: readonly AnalyzedRun[],
  options: { date: string; resultsDir: string }
): string {
  const lines: string[] = [];
  const arms = [
    ...new Set(analyzed.map((r) => armLabel(r.result.experiment))),
  ].sort();
  const priceSet = PRICE_PER_MILLION_TOKENS.output !== undefined;
  lines.push(`# Skills content comparison, ${options.date}`, '');
  lines.push(
    'Efficiency numbers are medians (min-max) over passing runs only. Pass counts cover all runs. Net tokens add the estimated tokens of skill content the agent read to the run total. Failed cmds exclude probe failures (a failing `supabase status`, or a command guarded with `|| true`); those are in the CSV as failedProbes. psql/docker counts direct psql, pg_dump, pg_restore, docker and podman calls and is not part of the verdict.',
    priceSet ? '' : 'No token price is set, so cost is not estimated.',
    ''
  );

  lines.push('## Setup check', '');
  for (const arm of arms) {
    const runs = analyzed.filter((r) => armLabel(r.result.experiment) === arm);
    const versions = [
      ...new Set(runs.map((r) => r.result.cliVersion ?? 'unknown')),
    ];
    const skills = [
      ...new Set(
        runs.map((r) => (r.result.skills?.available ?? []).join('+') || 'none')
      ),
    ];
    lines.push(
      `- Arm ${arm} (${[...new Set(runs.map((r) => r.result.experiment))].join(', ')}): CLI ${versions.join(', ')}; skills ${skills.join(', ')}`
    );
  }
  const displayInA = analyzed.filter(
    (r) =>
      armLabel(r.result.experiment) === 'A' && r.metrics.skillDisplayCalls > 0
  );
  if (displayInA.length > 0) {
    lines.push(
      '',
      `Arm A used \`skill display\` in ${displayInA.length} runs, so A is split below into runs that used it and runs that did not.`
    );
  }
  lines.push('');

  const topics = [
    ...new Set(
      analyzed
        .map((r) => r.metrics.expectedTopic)
        .filter((t): t is SkillTopic => !!t)
    ),
  ].sort();

  const armRuns = (runs: readonly AnalyzedRun[], arm: string) =>
    runs.filter((r) => armLabel(r.result.experiment) === arm);

  for (const topic of topics) {
    const runs = analyzed.filter((r) => r.metrics.expectedTopic === topic);
    lines.push(`## Topic: ${topic}`, '');
    const rows: Array<[string, readonly AnalyzedRun[]]> = [];
    for (const arm of arms) {
      const subset = armRuns(runs, arm);
      if (arm === 'A' && displayInA.length > 0) {
        rows.push(
          [
            'A (used skill display)',
            subset.filter((r) => r.metrics.skillDisplayCalls > 0),
          ],
          [
            'A (did not)',
            subset.filter((r) => r.metrics.skillDisplayCalls === 0),
          ]
        );
      } else rows.push([arm, subset]);
    }
    lines.push(...table(rows), '');

    const a = armRuns(runs, 'A');
    const b = armRuns(runs, 'B');
    const c = armRuns(runs, 'C');
    if (b.length > 0) {
      const groups = groupByLoading(b);
      lines.push(
        `B loading: ${groups.works.length} read the right topic and passed, ${groups.contentProblem.length} read it and failed (content problem), ${groups.loadingProblem.length} did not read it (loading problem, excluded from the verdict).`,
        ''
      );
      const { verdict, reasons } = topicVerdict(a, b);
      lines.push(
        `Verdict against A: **${verdict}**${reasons.length > 0 ? ` (${reasons.join('; ')})` : ''}`,
        ''
      );

      lines.push('Per eval, median change in passing runs:', '');
      lines.push(
        '| eval | metric | A | B | C | B vs A | B vs C |',
        '|---|---|---|---|---|---|---|'
      );
      const evals = [...new Set(runs.map((r) => r.result.eval))].sort();
      for (const evalId of evals) {
        const ea = a.filter((r) => r.result.eval === evalId);
        const eb = b.filter((r) => r.result.eval === evalId);
        const ec = c.filter((r) => r.result.eval === evalId);
        for (const [label, metric] of TABLE_COLUMNS) {
          lines.push(
            `| ${evalId} | ${label} | ${fmtSpread(passingSpread(ea, metric))} | ${fmtSpread(passingSpread(eb, metric))} | ${fmtSpread(passingSpread(ec, metric))} | ${delta(ea, eb, metric)} | ${delta(ec, eb, metric)} |`
          );
        }
        if (rangesOverlap(ea, eb) && Math.max(ea.length, eb.length) < 5) {
          lines.push(
            `| ${evalId} | note | B and A overlap on the main metrics: raise this eval to 5 runs | | | | |`
          );
        }
      }
      lines.push('');

      lines.push('Three worst B runs:', '');
      for (const run of worstRuns(b)) {
        const link = relative(
          ROOT,
          join(
            options.resultsDir,
            run.result.experiment,
            run.result.eval,
            `run-${run.result.run}`,
            'result.json'
          )
        );
        lines.push(
          `- [${run.result.eval} run ${run.result.run}](${link}): ${describeRun(run)}`
        );
      }
      lines.push('');
    }
  }

  lines.push('## Skill use (arms B, C, E)', '');
  lines.push(
    '| arm | every installed SKILL.md loaded | right supabase-cli topic read | runs |',
    '|---|---|---|---|'
  );
  for (const arm of arms.filter((x) => x !== 'A')) {
    const runs = armRuns(analyzed, arm);
    const loaded = runs.filter((r) => r.metrics.skillLoaded).length;
    const right = runs.filter((r) => r.metrics.rightTopicRead).length;
    lines.push(`| ${arm} | ${loaded} | ${right} | ${runs.length} |`);
  }
  lines.push('');
  return `${lines.join('\n')}\n`;
}

export async function compare(options: {
  resultsDir: string;
  outputDir: string;
  date: string;
  experiments?: string[];
}): Promise<{ reportPath: string; csvPath: string; runs: number }> {
  const results = await loadRuns(options.resultsDir, options.experiments);
  const analyzed = results.map((result) => ({
    result,
    metrics: computeRunMetrics(result),
  }));
  await mkdir(options.outputDir, { recursive: true });
  const reportPath = join(options.outputDir, 'report.md');
  const csvPath = join(options.outputDir, 'runs.csv');
  await writeFile(
    reportPath,
    renderReport(analyzed, {
      date: options.date,
      resultsDir: options.resultsDir,
    })
  );
  await writeFile(csvPath, toCsv(analyzed));
  return { reportPath, csvPath, runs: analyzed.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const date = readFlag(args, 'date') ?? new Date().toISOString().slice(0, 10);
  const experiments = readRepeatedFlag(args, 'experiment');
  const out = await compare({
    resultsDir: resolve(ROOT, readFlag(args, 'results-dir') ?? 'results/cli'),
    outputDir: resolve(
      ROOT,
      readFlag(args, 'output') ?? join('results', 'skills-comparison', date)
    ),
    date,
    experiments: experiments.length > 0 ? experiments : undefined,
  });
  console.log(`Compared ${out.runs} runs`);
  console.log(`Report: ${out.reportPath}`);
  console.log(`CSV:    ${out.csvPath}`);
}
