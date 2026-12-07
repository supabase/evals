import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import { inProjectDir } from '../../cli/lib/shell.js';
import { buildArmOf } from './aa-arms.js';
import { ARM_IDS, type ArmId, armShell } from './arm-form.js';

type StatusContext = Pick<LocalStackEvalContext, 'exec' | 'arm'>;

export type StatusOptions = {
  /** The arm to read; defaults to the run's own (`ctx.arm`). */
  arm?: ArmId;
  /** Project directory in the workspace; default is the workspace root. */
  dir?: string;
};

export type ArmStatus = {
  /** The arm's `status` exited 0 and printed an API or database URL. */
  running: boolean;
  exitCode: number | null;
  /** What the command printed, for failure notes. */
  raw: string;
  /** The `KEY=value` pairs `status -o env` printed: `API_URL`, `ANON_KEY`, … */
  env: Record<string, string>;
};

export type StackKeys = {
  apiUrl: string;
  /** `ANON_KEY`, else `PUBLISHABLE_KEY`. */
  anonKey: string;
  serviceRoleKey?: string;
  dbUrl?: string;
  env: Record<string, string>;
};

/** The build arm a context runs under (an A/A arm id resolves to its build), checked against the pinned arm ids. */
export function ctxArm(ctx: Pick<LocalStackEvalContext, 'arm'>): ArmId {
  const id = ctx.arm?.id;
  const build = buildArmOf(id);
  if (!build) {
    throw new Error(
      `status.ts needs a run on one of the arms ${ARM_IDS.join(', ')}; this run's arm is ${JSON.stringify(id)}`
    );
  }
  return build;
}

/** Parses `status -o env`: `KEY="value"`, `KEY='value'` or `KEY=value` lines. */
export function parseStatusEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const match = /^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)=(.*?)\s*$/.exec(line);
    if (!match) continue;
    const value = match[2];
    const quote = value[0];
    env[match[1]] =
      (quote === '"' || quote === "'") && value.endsWith(quote)
        ? value.slice(1, -1)
        : value;
  }
  return env;
}

/** Parses `status -o json`: an object of string values; anything else gives `{}`. */
export function parseStatusJson(text: string): Record<string, string> {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end < start) return {};
  try {
    const parsed: unknown = JSON.parse(text.slice(start, end + 1));
    if (parsed === null || typeof parsed !== 'object') return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string'
      )
    );
  } catch {
    return {};
  }
}

/** The shell line for the arm's `status -o <output>`. */
export function statusCommand(
  arm: ArmId,
  output: 'env' | 'json' = 'env'
): string {
  return armShell(arm, 'status', '-o', output);
}

/**
 * Reads the arm's own `status`, never the root form: `supabase spark status`
 * in the namespace arms, `supabase status --spark` in `flag`. The call goes
 * through `ctx.exec`, so the call log marks it as a harness call.
 */
export async function armStatus(
  ctx: StatusContext,
  options: StatusOptions & { output?: 'env' | 'json' } = {}
): Promise<ArmStatus> {
  const arm = options.arm ?? ctxArm(ctx);
  const output = options.output ?? 'env';
  const result = await ctx.exec(
    inProjectDir(options.dir, statusCommand(arm, output)),
    { timeoutMs: 60_000 }
  );
  const env =
    output === 'env'
      ? parseStatusEnv(result.stdout)
      : parseStatusJson(result.stdout);
  return {
    // A database-only stack (`services: []` on Postgres) has no API_URL.
    running: result.ok && Boolean(env.API_URL || env.DB_URL),
    exitCode: result.exitCode,
    raw: (result.stdout || result.stderr).trim(),
    env,
  };
}

/** The running stack's URL and keys from the arm's `status -o env`. Throws when it is not running. */
export async function stackKeys(
  ctx: StatusContext,
  options: StatusOptions = {}
): Promise<StackKeys> {
  const status = await armStatus(ctx, options);
  const anonKey = status.env.ANON_KEY || status.env.PUBLISHABLE_KEY;
  if (!status.running || !anonKey) {
    throw new Error(
      `stack is not running or status printed no anon key (exit ${status.exitCode}): ${status.raw.slice(0, 200)}`
    );
  }
  return {
    apiUrl: status.env.API_URL,
    anonKey,
    ...(status.env.SERVICE_ROLE_KEY
      ? { serviceRoleKey: status.env.SERVICE_ROLE_KEY }
      : {}),
    ...(status.env.DB_URL ? { dbUrl: status.env.DB_URL } : {}),
    env: status.env,
  };
}

/** A check that the arm's stack is running, with what `status` printed when it is not. */
export async function checkStackRunning(
  ctx: StatusContext,
  name = 'the stack is running'
): Promise<CheckResult> {
  const status = await armStatus(ctx);
  return {
    name,
    passed: status.running,
    ...(status.running ? {} : { notes: status.raw.slice(0, 200) }),
  };
}
