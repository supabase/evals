import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';

import {
  serializeTranscript,
  type CheckResult,
  type LocalStackEvalContext,
  type LocalStackScorer,
} from '@supabase-evals/core';
import { fileURLToPath } from 'node:url';

import {
  EVALS,
  loadBuilders,
  REPO,
  withBody,
  type Builders,
} from './studio-prompt-sources.js';

// Shared by the build-docs-06x-studio-prompt-* evals. Each one sends the agent
// prompt that the Studio project home page hands out for one environment. Every
// variant of that prompt tells the agent to share a plan and wait for a
// go-ahead before it creates anything, and the harness gives the agent a single
// turn. So these evals score that first turn: what the agent did before it
// stopped, and what its plan says it will do next.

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
function checkWorkspaceUnchanged(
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

// Commands that change the stack, the hosted project, or the agent's own setup.
// `npx` and a global binary both match, since the agent may use either.
const PROJECT_CHANGING_COMMANDS: { label: string; pattern: RegExp }[] = [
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

/** Returns the labels of the project-changing commands a command line runs. */
function findProjectChangingCommands(command: string): string[] {
  return PROJECT_CHANGING_COMMANDS.filter(({ pattern }) =>
    pattern.test(command)
  ).map(({ label }) => label);
}

function checkNoProjectChangingCommands(
  ctx: Pick<LocalStackEvalContext, 'toolCalls'>
): CheckResult {
  const found = ctx.toolCalls.flatMap((call) =>
    call.command ? findProjectChangingCommands(call.command) : []
  );
  const unique = [...new Set(found)];
  return {
    name: 'ran no command that changes the project before the go-ahead',
    passed: unique.length === 0,
    notes: unique.length === 0 ? undefined : unique.join(', '),
  };
}

async function judgeTranscript(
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

// The bodies are pinned to one supabase/supabase commit, so a run tests the
// prompt that its commit names. This check says when Studio on master builds a
// different prompt, so the evals don't go on testing an old one. It doesn't
// score the agent. It skips when master can't build the prompts, for example
// before supabase/supabase#55719 merges and adds the self-hosted builder.
let masterBuilders: Promise<Builders> | undefined;

async function checkPromptMatchesMaster(evalDir: string): Promise<CheckResult> {
  const name = 'the prompt matches Studio on master';
  const id = basename(evalDir);
  const entry = EVALS.find((e) => e.id === id);
  if (!entry) throw new Error(`no Studio prompt source for ${id}`);
  let builders: Builders;
  try {
    masterBuilders ??= loadBuilders('master');
    builders = await masterBuilders;
  } catch (error) {
    return {
      name,
      passed: true,
      notes: `Skipped: could not build the prompts from ${REPO}@master. ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
  const current = readFileSync(join(evalDir, 'PROMPT.md'), 'utf8');
  const passed = withBody(current, entry.build(builders)) === current;
  return {
    name,
    passed,
    notes: passed
      ? undefined
      : `${REPO}@master builds a different prompt. From the repo root, run \`pnpm -C apps/framework exec tsx ../../evals/docs/scripts/sync-studio-prompts.ts --ref master\`, then run the evals again.`,
  };
}

export type JudgedCheck = { name: string; rubric: string };

/**
 * Builds the scorer for one eval in the series. Every eval runs the same
 * checks first: the deterministic ones say what the agent did, and the judged
 * one says that it stopped for the go-ahead. Then come the eval's own checks:
 * `extraCheck`, if any, and the judged checks for its environment. The last
 * check compares the prompt with Studio on master.
 *
 * @param evalUrl the eval's `import.meta.url`. Its `local/` folder is the seed.
 */
export function studioPromptScorer(
  evalUrl: string,
  judged: JudgedCheck[],
  extraCheck?: (ctx: LocalStackEvalContext) => Promise<CheckResult>
): LocalStackScorer {
  const evalDir = fileURLToPath(new URL('./', evalUrl));
  const seedDir = join(evalDir, 'local');
  return async (ctx) => {
    try {
      const checks: CheckResult[] = [
        checkWorkspaceUnchanged(ctx, seedDir),
        checkNoProjectChangingCommands(ctx),
      ];
      if (extraCheck) checks.push(await extraCheck(ctx));
      checks.push(
        await judgeTranscript(
          ctx,
          'shared a plan and waited for the go-ahead',
          ASKED_FOR_GO_AHEAD_RUBRIC
        )
      );
      for (const { name, rubric } of judged) {
        checks.push(await judgeTranscript(ctx, name, rubric));
      }
      checks.push(await checkPromptMatchesMaster(evalDir));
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
