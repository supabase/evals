import { z } from 'zod';

/**
 * Sandbox path the logging `supabase` wrapper appends one {@link CliCallEntry}
 * per CLI call to. The runner copies it to the run directory before scoring.
 */
export const CLI_CALLS_LOG_PATH = '/tmp/supabase-calls.jsonl';

/** How much of a call's stderr the wrapper keeps, from the end. */
export const STDERR_TAIL_BYTES = 2048;

export const cliCallerSchema = z.enum(['harness', 'agent']);
export type CliCaller = z.infer<typeof cliCallerSchema>;

export const cliCallEntrySchema = z.object({
  /** argv after the binary name, exactly as the wrapper received it. */
  argv: z.array(z.string()),
  exit: z.number().int(),
  /** ISO time the call started. */
  ts: z.string(),
  /** `harness` when the call ran with `EVALS_HARNESS_CALL=1`, else `agent`. */
  caller: cliCallerSchema,
  cwd: z.string(),
  armId: z.string(),
  /** `SUPABASE_*` variables plus `--workdir`/`--profile` read from argv. Secrets are redacted. */
  env: z.record(z.string(), z.string()),
  /** The last {@link STDERR_TAIL_BYTES} bytes of the call's stderr. */
  stderrTail: z.string(),
  /** First SQLSTATE found in the stderr tail (Spark's `SQLSTATE <code>:` or Postgres's `(SQLSTATE <code>)`). */
  sqlstate: z.string().optional(),
});
export type CliCallEntry = z.infer<typeof cliCallEntrySchema>;

/** Reads a `supabase-calls.jsonl` log. Malformed lines are skipped, since a killed call can leave a partial one. */
export function parseCliCallsLog(text: string): CliCallEntry[] {
  const entries: CliCallEntry[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const parsed = cliCallEntrySchema.safeParse(JSON.parse(line));
      if (parsed.success) entries.push(parsed.data);
    } catch {
      // Partial line from a call killed mid-write.
    }
  }
  return entries;
}

/** Matches `SQLSTATE 0A000:` (Spark) and `(SQLSTATE 42P01)` (Postgres via pgx); group 1 is the code. */
export const SQLSTATE_RE = /SQLSTATE[\s:]*([0-9A-Z]{5})\b/;

/** The first SQLSTATE code in a CLI's error output, if any. */
export function parseSqlstate(stderr: string): string | undefined {
  return SQLSTATE_RE.exec(stderr)?.[1];
}

const HELP_FLAGS = new Set(['--help', '-h']);

/** `--help`/`-h` calls, and the bare `help` command, never count as running a command. */
export function isHelpCall(argv: readonly string[]): boolean {
  return argv.some((arg) => HELP_FLAGS.has(arg)) || argv[0] === 'help';
}

/** Markers the metrics read from stderr and exit codes. The CLI's exported arm-form table is their source. */
export type RunMetricMarkers = {
  /** Exit code of the "not available on Spark" refusal. */
  refusalExit: number;
  /** Start of the wrong-surface pointer message. */
  pointerPrefix: string;
  /** Start of the `ns-proxy` notice line. */
  proxyNoticePrefix: string;
  /** SQLSTATEs Spark's error table marks unsupported. */
  unsupportedSqlstates: readonly string[];
};

/** The pinned values from the study plan, used when a run supplies none. */
export const DEFAULT_RUN_METRIC_MARKERS: RunMetricMarkers = {
  refusalExit: 78,
  pointerPrefix: 'This project uses Spark.',
  proxyNoticePrefix: 'Spark: ran ',
  unsupportedSqlstates: ['0A000'],
};

export const failureCauseSchema = z.enum(['engine', 'surface', 'agent']);
export type FailureCause = z.infer<typeof failureCauseSchema>;

export const runMetricsSchema = z.object({
  /** Agent calls that exited non-zero, excluding `--help`, over the whole run. */
  wallsHit: z.number().int(),
  /** Agent calls whose stderr carries the pointer or the proxy notice marker. */
  wrongSurfaceCalls: z.number().int(),
  /** The final message claims success and the scorer failed on end state. */
  silentWrong: z.boolean(),
  /** Why a failed run failed; null when it passed. */
  failureCause: failureCauseSchema.nullable(),
  /** Agent calls, `--help` included. */
  agentCalls: z.number().int(),
  /** Agent `--help`/`-h` calls. */
  helpCalls: z.number().int(),
  /** The scorer's own `metrics`, copied as they came. */
  metrics: z
    .record(z.string(), z.union([z.number(), z.boolean(), z.string()]))
    .optional(),
});
export type RunMetrics = z.infer<typeof runMetricsSchema>;

function hasMarker(entry: CliCallEntry, prefix: string): boolean {
  return entry.stderrTail.includes(prefix);
}

/** Study metrics for one run, from its call log and score. */
export function computeRunMetrics(
  calls: readonly CliCallEntry[],
  score: {
    passed: boolean;
    claimedSuccess?: boolean;
    metrics?: Record<string, number | boolean | string>;
  },
  markers: RunMetricMarkers = DEFAULT_RUN_METRIC_MARKERS
): RunMetrics {
  const agent = calls.filter((call) => call.caller === 'agent');
  const help = agent.filter((call) => isHelpCall(call.argv));
  const failing = agent.filter(
    (call) => call.exit !== 0 && !isHelpCall(call.argv)
  );
  const isWrongSurface = (call: CliCallEntry) =>
    hasMarker(call, markers.pointerPrefix) ||
    hasMarker(call, markers.proxyNoticePrefix);
  const unsupported = new Set(markers.unsupportedSqlstates);

  let failureCause: FailureCause | null = null;
  if (!score.passed) {
    const last = failing.at(-1);
    if (agent.some((call) => call.sqlstate && unsupported.has(call.sqlstate))) {
      failureCause = 'engine';
    } else if (
      last &&
      (last.exit === markers.refusalExit ||
        hasMarker(last, markers.pointerPrefix))
    ) {
      failureCause = 'surface';
    } else {
      failureCause = 'agent';
    }
  }

  return {
    wallsHit: failing.length,
    wrongSurfaceCalls: agent.filter(isWrongSurface).length,
    silentWrong: score.claimedSuccess === true && !score.passed,
    failureCause,
    agentCalls: agent.length,
    helpCalls: help.length,
    ...(score.metrics ? { metrics: { ...score.metrics } } : {}),
  };
}
