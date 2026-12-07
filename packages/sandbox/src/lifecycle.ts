import type { CommandResult } from '@supabase-evals/core';

/** What a lifecycle factory gets: the arm, and ways to call its CLI as the harness. */
export interface LifecycleContext {
  /** The runtime's arm id; undefined for a runtime without one. */
  armId?: string;
  /** Runs `supabase <argv>` in the workspace as a harness call. `stdin` is piped in. */
  run(
    argv: readonly string[],
    options?: { stdin?: string; timeoutMs?: number }
  ): Promise<CommandResult>;
  /** Runs a shell command in the workspace as the sandbox user, as a harness call. */
  exec(
    command: string,
    options?: { timeoutMs?: number }
  ): Promise<CommandResult>;
  /** The agent's `$HOME` in the sandbox. */
  home: string;
  /** Absolute workspace path in the sandbox. */
  workspace: string;
  /** Services the eval asked for; undefined means the full stack. */
  includeServices?: readonly string[];
}

/**
 * Every harness-side CLI call on the local stack goes through one of these.
 * The default lifecycle makes exactly the calls the harness made before hooks
 * existed.
 */
export interface LocalStackLifecycle {
  /** Edits workspace files after `local/` is copied in, before `cleanup`. */
  prepare(): Promise<void>;
  /** Stops a stack a dead run left behind. Idempotent, and never deletes the workspace. */
  cleanup(): Promise<void>;
  /** Starts the stack before the agent turn. */
  start(): Promise<void>;
  /** Applies the scenario's `SEED.sql` to the running stack. */
  seed(sql: string): Promise<void>;
  /** The stack's `status -o json` call. Exit 0 means running. */
  status(): Promise<CommandResult>;
  /** Stops the stack, keeping its data, when the agent should start it. */
  stop(): Promise<void>;
  /** Repairs what the agent tore down, before scoring. */
  ensureReady(): Promise<void>;
  /** Stops the stack and deletes its data after scoring. */
  teardown(): Promise<void>;
}

/** Per-arm hooks; any hook left out keeps the default. */
export type LifecycleFactory = (
  ctx: LifecycleContext
) => Partial<LocalStackLifecycle>;

/** Length of the quoted string or identifier at the start of `rest`, with `''` as an escape and `\\x` when `escapes`. */
function quotedLength(rest: string, escapes: boolean): number {
  const quote = rest[0];
  let j = 1;
  while (j < rest.length) {
    if (escapes && rest[j] === '\\') j += 2;
    else if (rest[j] === quote) {
      if (rest[j + 1] !== quote) return j + 1;
      j += 2;
    } else j += 1;
  }
  return rest.length;
}

/** Length of the (nesting) block comment at the start of `rest`. */
function blockCommentLength(rest: string): number {
  let depth = 0;
  let j = 0;
  while (j < rest.length) {
    if (rest.startsWith('/*', j)) {
      depth += 1;
      j += 2;
    } else if (rest.startsWith('*/', j)) {
      depth -= 1;
      j += 2;
      if (depth === 0) return j;
    } else j += 1;
  }
  return rest.length;
}

/**
 * Splits a SQL script on top-level semicolons. Postgres `db query` runs one
 * statement per call, so a multi-statement seed goes one call at a time.
 * Skips semicolons inside quotes (backslash escapes in `E'...'`), dollar
 * quotes and comments (block comments nest, as in Postgres); comment-only and
 * empty chunks are dropped.
 */
export function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let hasCode = false;
  const flush = (end: number) => {
    if (hasCode) statements.push(sql.slice(start, end).trim());
    start = end;
    hasCode = false;
  };
  let i = 0;
  while (i < sql.length) {
    const rest = sql.slice(i);
    let skip = 0;
    if (rest.startsWith('--')) {
      const eol = rest.indexOf('\n');
      skip = eol === -1 ? rest.length : eol;
    } else if (rest.startsWith('/*')) {
      skip = blockCommentLength(rest);
    } else if (rest[0] === "'" || rest[0] === '"') {
      const escapes =
        rest[0] === "'" &&
        /[eE]/.test(sql[i - 1] ?? '') &&
        !/[\w$]/.test(sql[i - 2] ?? '');
      skip = quotedLength(rest, escapes);
      hasCode = true;
    } else {
      // `$` inside an identifier (`a$b$`) does not open a dollar quote.
      const tag = /[\w$]/.test(sql[i - 1] ?? '')
        ? undefined
        : /^\$[A-Za-z_][A-Za-z_0-9]*\$|^\$\$/.exec(rest)?.[0];
      if (tag) {
        const close = rest.indexOf(tag, tag.length);
        skip = close === -1 ? rest.length : close + tag.length;
        hasCode = true;
      } else if (rest[0] === ';') {
        flush(i + 1);
        i += 1;
        continue;
      } else {
        if (!/\s/.test(rest[0])) hasCode = true;
        skip = 1;
      }
    }
    i += skip;
  }
  flush(sql.length);
  return statements;
}

/**
 * Applies a seed through `run`, one statement at a time; a script with a
 * single statement is sent unchanged.
 */
export async function seedByStatement(
  sql: string,
  run: (statement: string) => Promise<CommandResult>
): Promise<void> {
  const statements = splitSqlStatements(sql);
  for (const statement of statements.length > 1 ? statements : [sql]) {
    const result = await run(statement);
    if (!result.ok) {
      throw new Error(`[seed] failed: ${result.stderr || result.stdout}`);
    }
  }
}
