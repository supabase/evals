import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import { parse } from 'smol-toml';
import { errorMessage } from '../../cli/lib/shell.js';
import { armShell } from './arm-form.js';
import { type AppTestOptions, runAppTests } from './app-tests/index.js';
import { startApp } from './app-tests/start-app.js';
import { sparkQuery } from './query.js';
import { ctxArm, stackKeys } from './status.js';
import { databaseRows, missingColumns } from './types-file.js';

/**
 * Checks the three Level 2 flow scenarios share. Scenario-specific checks stay
 * in each `EVAL.ts`; the arm-aware pieces (`status.ts`, `query.ts`, `calls.ts`,
 * `app-tests`) come from `../lib`.
 */

type FlowContext = Pick<
  LocalStackEvalContext,
  'exec' | 'arm' | 'readFile' | 'fileExists'
>;

/** A check whose body threw (a stack that is down, a file that is gone) is a failed check, not a crashed scorer. */
export async function guard(
  name: string,
  body: () => Promise<Omit<CheckResult, 'name'>>
): Promise<CheckResult> {
  try {
    return { name, ...(await body()) };
  } catch (error) {
    return { name, passed: false, notes: errorMessage(error) };
  }
}

export type Engine = 'spark' | 'postgres';

/** The engine `supabase/config.toml` selects: Spark only when `[experimental.spark] enabled = true`. */
export function engineOfConfig(toml: string): Engine {
  const spark = (
    parse(toml) as { experimental?: { spark?: { enabled?: unknown } } }
  ).experimental?.spark;
  return spark?.enabled === true ? 'spark' : 'postgres';
}

/**
 * The project's engine is the arm's: Spark in every Spark arm, Postgres in
 * `postgres`. A project switched to the other engine (a config edit, or a
 * `supabase init` without the opt-in) fails here, so a stack of the wrong
 * engine can never pass.
 */
export function checkProjectEngine(ctx: FlowContext): Promise<CheckResult> {
  const expected: Engine = ctxArm(ctx) === 'postgres' ? 'postgres' : 'spark';
  return guard(`the project runs on ${expected}`, async () => {
    const actual = engineOfConfig(await ctx.readFile('supabase/config.toml'));
    return {
      passed: actual === expected,
      ...(actual === expected
        ? {}
        : { notes: `supabase/config.toml selects ${actual}` }),
    };
  });
}

/**
 * A checked-in TypeScript file whose exported `Database` type has every
 * `expected` column in its table's `Row` type, wherever the project keeps it.
 * Read from the syntax tree, so a comment or a string that names the columns
 * does not count.
 */
export function checkTypesFileDescribes(
  ctx: Pick<LocalStackEvalContext, 'exec' | 'readFile'>,
  name: string,
  expected: Record<string, readonly string[]>
): Promise<CheckResult> {
  return guard(name, async () => {
    const found = await ctx.exec(
      "grep -rl --include='*.ts' --include='*.mts' -e 'Database' . --exclude-dir=node_modules --exclude-dir=.git || true"
    );
    const files = found.stdout.split('\n').filter(Boolean);
    const missing: string[] = [];
    for (const file of files) {
      const gaps = missingColumns(
        databaseRows(await ctx.readFile(file)),
        expected
      );
      if (gaps.length === 0) return { passed: true, notes: file };
      missing.push(`${file}: missing ${gaps.join(', ')}`);
    }
    return {
      passed: false,
      notes: missing.join('; ') || 'no .ts file exports a Database type',
    };
  });
}

/** Selecting the columns fails unless every one exists, on Postgres and on Spark alike. */
export function checkColumns(
  ctx: Pick<LocalStackEvalContext, 'exec' | 'arm'>,
  name: string,
  table: string,
  columns: string[]
): Promise<CheckResult> {
  return guard(name, async () => {
    await sparkQuery(ctx, `select ${columns.join(', ')} from ${table} limit 1`);
    return { passed: true };
  });
}

/** Migration files in the workspace, name to contents. */
export async function workspaceMigrations(
  ctx: Pick<LocalStackEvalContext, 'exec' | 'readFile'>
): Promise<Map<string, string>> {
  const listed = await ctx.exec(
    'ls -1 supabase/migrations 2>/dev/null | grep "\\.sql$" || true'
  );
  const files = new Map<string, string>();
  for (const name of listed.stdout.split('\n').filter(Boolean)) {
    files.set(name, await ctx.readFile(`supabase/migrations/${name}`));
  }
  return files;
}

/** The scenario's own migrations, from its `local/` folder on the host. */
export function scenarioMigrations(scenarioDir: string): Map<string, string> {
  const dir = join(scenarioDir, 'local/supabase/migrations');
  return new Map(
    readdirSync(dir)
      .filter((name) => name.endsWith('.sql'))
      .map((name) => [name, readFileSync(join(dir, name), 'utf8')])
  );
}

/** The migrations the project started with are still there, byte for byte: the agent fixed the database, not the history. */
export function checkMigrationsUntouched(
  original: Map<string, string>,
  current: Map<string, string>
): CheckResult {
  const changed = [...original]
    .filter(([name, sql]) => current.get(name) !== sql)
    .map(([name]) => name);
  return {
    name: 'the existing migrations are unchanged',
    passed: changed.length === 0,
    ...(changed.length > 0
      ? { notes: `changed or removed: ${changed.join(', ')}` }
      : {}),
  };
}

/** Replays the migrations on the local database, in the arm's own `db reset` form. */
export async function dbReset(
  ctx: Pick<LocalStackEvalContext, 'exec' | 'arm'>
): Promise<CheckResult> {
  return guard('`db reset` replays the migrations', async () => {
    const result = await ctx.exec(armShell(ctxArm(ctx), 'db reset'), {
      timeoutMs: 600_000,
    });
    return {
      passed: result.ok,
      ...(result.ok
        ? {}
        : {
            notes: `exit ${result.exitCode}: ${(result.stderr || result.stdout).trim().slice(-300)}`,
          }),
    };
  });
}

/**
 * Starts the agent's app the way the harness does and runs the hidden app
 * tests against it. An app that does not install or start is one failed check
 * and the tests are not run.
 */
export async function appChecks(
  ctx: Pick<LocalStackEvalContext, 'exec' | 'arm'>,
  options: AppTestOptions = {}
): Promise<CheckResult[]> {
  try {
    const keys = await stackKeys(ctx);
    const app = await startApp(ctx, { keys });
    if (!app.check.passed) return [app.check];
    return [
      app.check,
      ...(await runAppTests(
        { appUrl: app.appUrl, supabaseUrl: keys.apiUrl, anonKey: keys.anonKey },
        {
          database: async (sql) => (await sparkQuery(ctx, sql)).rows,
          ...options,
        }
      )),
    ];
  } catch (error) {
    return [
      {
        name: 'the app installs and starts',
        passed: false,
        notes: errorMessage(error),
      },
    ];
  }
}
