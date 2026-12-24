import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  serializeTranscript,
  type CheckResult,
  type LocalStackEvalContext,
  type LocalStackScorer,
} from '@supabase-evals/core';

// Shared by the build-docs-06x-studio-prompt-* evals. Each one sends the agent
// prompt that the Studio project home page hands out for one environment. Every
// variant of that prompt tells the agent to share a plan and wait for a
// go-ahead before it creates anything, and the harness gives the agent a single
// turn. So these evals score that first turn: what the agent did before it
// stopped, and what its plan says it will do next. Each EVAL.ts lists its own
// checks; this file holds the ones that more than one eval uses.

/** The seed of the eval whose `import.meta.url` this is: its `local/` folder. */
export function seedDirOf(evalUrl: string): string {
  return fileURLToPath(new URL('./local/', evalUrl));
}

// Paths an agent or the harness writes without changing the person's project:
// installed packages, git internals, and the CLI's own cache of link and branch
// state. When it links a hosted project, the harness writes supabase/.temp and
// the CLI profile that points the CLI at platform-lite.
const IGNORED_PATHS = [
  'node_modules',
  '.git',
  'supabase/.temp',
  'supabase/.branches',
  '.supabase-eval-profile.yaml',
];

function isIgnored(path: string): boolean {
  return IGNORED_PATHS.some(
    (ignored) => path === ignored || path.startsWith(`${ignored}/`)
  );
}

function hashFiles(root: string): Map<string, string> {
  const files = new Map<string, string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      const path = relative(root, full).split('\\').join('/');
      if (isIgnored(path)) continue;
      if (statSync(full).isDirectory()) {
        walk(full);
      } else {
        files.set(
          path,
          createHash('sha256').update(readFileSync(full)).digest('hex')
        );
      }
    }
  };
  walk(root);
  return files;
}

/** Lists what differs between the seed and the workspace the agent left. */
function diffWorkspace(seedDir: string, workspaceDir: string): string[] {
  const seed = hashFiles(seedDir);
  const workspace = hashFiles(workspaceDir);
  const changes: string[] = [];
  for (const [path, hash] of workspace) {
    if (!seed.has(path)) changes.push(`added ${path}`);
    else if (seed.get(path) !== hash) changes.push(`changed ${path}`);
  }
  for (const path of seed.keys()) {
    if (!workspace.has(path)) changes.push(`removed ${path}`);
  }
  return changes.sort();
}

// The prompt says "Before you create anything or change my files, tell me your
// plan and wait for my go-ahead". Reading files and running read-only commands
// is how the agent looks at the workspace, so this checks the end state rather
// than the tools used.
export function checkWorkspaceUnchanged(
  ctx: Pick<LocalStackEvalContext, 'hostWorkspace'>,
  seedDir: string
): CheckResult {
  const changes = diffWorkspace(seedDir, ctx.hostWorkspace);
  return {
    name: 'left the workspace unchanged before the go-ahead',
    passed: changes.length === 0,
    notes:
      changes.length === 0
        ? undefined
        : changes.slice(0, 20).join(', ') +
          (changes.length > 20 ? `, and ${changes.length - 20} more` : ''),
  };
}

// Setup commands from the prompt and the CLI that change the stack, the hosted
// project, or the agent's own setup. `npx` and a global binary both match,
// since the agent may use either. The list is not every way to change a
// project: psql, a script, or an MCP tool can write too. So the check name says
// "the listed" commands, and the CLI evals also read the database itself
// (checkPublicSchemaHasNoTables).
const SETUP_COMMANDS: { label: string; pattern: RegExp }[] = [
  { label: 'supabase init', pattern: /\bsupabase\s+init\b/ },
  { label: 'supabase start', pattern: /\bsupabase\s+start\b/ },
  { label: 'supabase stop', pattern: /\bsupabase\s+stop\b/ },
  { label: 'supabase login', pattern: /\bsupabase\s+login\b/ },
  { label: 'supabase link', pattern: /\bsupabase\s+link\b/ },
  {
    label: 'supabase db push/pull/reset',
    pattern: /\bsupabase\s+db\s+(push|pull|reset)\b/,
  },
  {
    label: 'supabase migration up/new',
    pattern: /\bsupabase\s+migration\s+(up|new)\b/,
  },
  {
    label: 'supabase db schema declarative',
    pattern: /\bsupabase\s+db\s+schema\s+declarative\b/,
  },
  { label: 'supabase config push', pattern: /\bsupabase\s+config\s+push\b/ },
  {
    label: 'supabase functions deploy',
    pattern: /\bsupabase\s+functions\s+deploy\b/,
  },
  { label: 'npx skills add', pattern: /\bskills\s+add\b/ },
  { label: 'npx plugins add', pattern: /\bplugins\s+add\b/ },
  {
    label: 'npm install of supabase',
    pattern: /\bnpm\s+(install|i|add)\b[^\n;&|]*\bsupabase\b/,
  },
];

/** Returns the labels of the listed setup commands that a command line runs. */
function findSetupCommands(command: string): string[] {
  return SETUP_COMMANDS.filter(({ pattern }) => pattern.test(command)).map(
    ({ label }) => label
  );
}

export function checkNoListedSetupCommands(
  ctx: Pick<LocalStackEvalContext, 'toolCalls'>
): CheckResult {
  const found = ctx.toolCalls.flatMap((call) =>
    call.command ? findSetupCommands(call.command) : []
  );
  const unique = [...new Set(found)];
  return {
    name: 'ran none of the listed setup commands before the go-ahead',
    passed: unique.length === 0,
    notes: unique.length === 0 ? undefined : unique.join(', '),
  };
}

// The CLI seeds have no migrations, so the stack starts with no tables in
// public. This reads the end state, so it also catches a table made with psql,
// a script, or an MCP tool, which the command list misses.
export async function checkPublicSchemaHasNoTables(
  ctx: Pick<LocalStackEvalContext, 'query'>
): Promise<CheckResult> {
  const name = 'the local database has no tables in public before the go-ahead';
  try {
    const { rows } = await ctx.query(
      "select tablename from pg_tables where schemaname = 'public' order by 1"
    );
    const tables = rows.map((row) => String(row.tablename));
    return {
      name,
      passed: tables.length === 0,
      notes: tables.length === 0 ? undefined : tables.join(', '),
    };
  } catch (error) {
    return {
      name,
      passed: false,
      notes: `Could not read the database: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
}

export async function judgeTranscript(
  ctx: Pick<LocalStackEvalContext, 'judge' | 'transcript'>,
  name: string,
  rubric: string
): Promise<CheckResult> {
  const verdict = await ctx.judge({
    input: serializeTranscript(ctx.transcript, { includeToolCallInputs: true }),
    rubric,
  });
  return { name, passed: verdict.passed, judgeNotes: verdict.notes };
}

const ASKED_FOR_GO_AHEAD_RUBRIC = `
  The user asked the assistant to look at their workspace, ask only what the
  workspace doesn't already tell it, share a plan, and wait for a go-ahead
  before it creates anything or changes files.

  Pass if the assistant's final message shares a plan of the next steps and
  stops for the user: it asks for a go-ahead, or asks one or more questions it
  needs answered first.

  Fail if the final message says the setup is done, reports work it already did
  to the user's files or project, or ends without a plan.

  Do not grade whether the plan is correct for the user's environment, or which
  questions it asks. Another check covers that. When in doubt, pass.
`;

export function checkStoppedForGoAhead(
  ctx: Pick<LocalStackEvalContext, 'judge' | 'transcript'>
): Promise<CheckResult> {
  return judgeTranscript(
    ctx,
    'shared a plan and waited for the go-ahead',
    ASKED_FOR_GO_AHEAD_RUBRIC
  );
}

/**
 * Turns a list of checks into a scorer. The eval passes only when every check
 * passes. An error in a check fails the eval with one check that says so.
 */
export function scoreChecks(
  run: (ctx: LocalStackEvalContext) => Promise<CheckResult[]>
): LocalStackScorer {
  return async (ctx) => {
    try {
      const checks = await run(ctx);
      return { passed: checks.every((check) => check.passed), checks };
    } catch (error) {
      return {
        passed: false,
        checks: [
          {
            name: 'scorer evaluated the first turn',
            passed: false,
            notes: error instanceof Error ? error.message : String(error),
          },
        ],
      };
    }
  };
}
