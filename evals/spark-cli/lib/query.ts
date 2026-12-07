import type { LocalStackEvalContext } from '@supabase-evals/core';
import { inProjectDir } from '../../cli/lib/shell.js';
import { armShell } from './arm-form.js';
import { ctxArm, type StatusOptions } from './status.js';

type QueryContext = Pick<LocalStackEvalContext, 'exec' | 'arm'>;

/** Rows from `db query -o json`: a plain array, or an object that wraps one. */
export function parseQueryRows(
  stdout: string
): Record<string, unknown>[] | undefined {
  const candidates = [stdout.trim()];
  const start = stdout.indexOf('[');
  const end = stdout.lastIndexOf(']');
  if (start !== -1 && end > start)
    candidates.push(stdout.slice(start, end + 1));
  for (const text of candidates) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (Array.isArray(parsed)) return parsed;
      if (parsed !== null && typeof parsed === 'object') {
        for (const value of Object.values(parsed)) {
          if (Array.isArray(value)) return value;
        }
      }
    } catch {
      // try the next candidate
    }
  }
  return undefined;
}

/**
 * Runs `sql` through the arm's own `db query` and returns its rows. Spark has
 * no Postgres wire endpoint, so scorers use this instead of `ctx.query`.
 */
export async function sparkQuery(
  ctx: QueryContext,
  sql: string,
  options: StatusOptions = {}
): Promise<{ rows: Record<string, unknown>[] }> {
  const arm = options.arm ?? ctxArm(ctx);
  const result = await ctx.exec(
    inProjectDir(options.dir, armShell(arm, 'db query', '-o', 'json', sql)),
    { timeoutMs: 60_000 }
  );
  const rows = result.ok ? parseQueryRows(result.stdout) : undefined;
  if (!rows) {
    throw new Error(
      `db query failed (exit ${result.exitCode}): ${(result.stderr || result.stdout).trim().slice(0, 300)}`
    );
  }
  return { rows };
}

/** `count(*)` of `table` through the arm's `db query`, or `undefined` when the query fails (stack down, table gone). */
export async function countRows(
  ctx: QueryContext,
  table: string,
  options: StatusOptions = {}
): Promise<number | undefined> {
  const result = await sparkQuery(
    ctx,
    `select count(*) as n from ${table}`,
    options
  ).catch(() => undefined);
  return result ? Number(result.rows[0]?.n) : undefined;
}
