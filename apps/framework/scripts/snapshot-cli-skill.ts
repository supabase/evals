#!/usr/bin/env tsx
/**
 * Generates `skills/supabase-cli@<variant>/` from `supabase skill display`
 * output, plus a sidecar `skills/supabase-cli@<variant>.snapshot.json`
 * recording which CLI it came from. Skill-content experiments install the
 * folder as the `supabase-cli` skill (see experiments/cli/lib/skills-matrix.ts).
 *
 * Run from apps/framework, with exactly one CLI source:
 *
 *   # a released CLI from npm, rendered on this machine
 *   node --import tsx/esm scripts/snapshot-cli-skill.ts \
 *     --cli-version 3.6.0-beta.39 --variant beta-3.6.0-beta.39
 *
 *   # a pushed supabase/cli commit, built like `cliRevision` and rendered in a
 *   # throwaway Linux container (needs Docker)
 *   node --import tsx/esm scripts/snapshot-cli-skill.ts \
 *     <full-cli-sha> --variant db-query-r1
 *
 *   # the same pushed commit, rendered from a local checkout of it with bun
 *   # (no Docker); the checkout's HEAD must be <full-cli-sha> and its
 *   # dependencies installed. The version string matches the CI build's.
 *   node --import tsx/esm scripts/snapshot-cli-skill.ts \
 *     <full-cli-sha> --checkout ~/cli-at-sha --variant db-query-r1
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, realpathSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { resolveCliBuild } from '../../../packages/sandbox/src/cli-build.js';

const exec = promisify(execFile);
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const RENDER_IMAGE = 'node:22-slim';
const VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/;
const VARIANT_RE = /^[a-z0-9][a-z0-9._-]*$/i;

export const SKILL_NAME = 'supabase-cli';
export const OVERVIEW_TOPIC = 'overview';
export const REFERENCE_TOPICS = [
  'db-query',
  'functions',
  'local-dev',
  'migrations',
  'storage',
  'test-db',
] as const;

export const SKILL_DESCRIPTION =
  'Use when doing ANY task with the Supabase CLI (`supabase` command). Triggers: running the local stack (start, status, stop, named stacks, Docker, stale or stuck containers); schema changes and migrations (migration new, up, list, repair, db diff, db reset, db push, db pull, dump, reconciling migration history); running and debugging SQL with db query, including slow queries, data questions and hosted read-only queries; Edge Functions (functions new, serve, deploy, download, local secrets); database and pgTAP tests (test db, test new, RLS policy tests, fixing failing suites); Storage objects (storage ls, cp, mv, rm, buckets); linking projects, targeting local or hosted with --remote, and CLI errors, flags or version differences.';

/** `skills/supabase-cli@<variant>` and its `.snapshot.json`. */
export function skillPaths(variant: string): {
  skillDir: string;
  snapshotPath: string;
} {
  const folder = `${SKILL_NAME}@${variant}`;
  return {
    skillDir: join(ROOT, 'skills', folder),
    snapshotPath: join(ROOT, 'skills', `${folder}.snapshot.json`),
  };
}

export type SnapshotArgs =
  | { sha: string; checkout?: string; variant: string }
  | { cliVersion: string; variant: string };

/** `(<cli-sha> [--checkout <dir>] | --cli-version <version>) --variant <name>` */
export function parseSnapshotArgs(argv: readonly string[]): SnapshotArgs {
  let sha: string | undefined;
  let cliVersion: string | undefined;
  let variant: string | undefined;
  let checkout: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (
      arg === '--cli-version' ||
      arg === '--variant' ||
      arg === '--checkout'
    ) {
      const value = argv[++i];
      if (!value || value.startsWith('--')) {
        throw new Error(`${arg} needs a value`);
      }
      if (arg === '--variant') variant = value;
      else if (arg === '--checkout') checkout = value;
      else cliVersion = value.replace(/^v/, '');
    } else if (arg.startsWith('--')) {
      throw new Error(`unknown option ${arg}`);
    } else if (sha !== undefined) {
      throw new Error(`unexpected argument ${arg}`);
    } else {
      sha = arg;
    }
  }
  if (!variant) throw new Error('--variant is required');
  if (!VARIANT_RE.test(variant))
    throw new Error(`invalid --variant ${variant}`);
  if ((sha === undefined) === (cliVersion === undefined)) {
    throw new Error('pass exactly one of <cli-sha> or --cli-version');
  }
  if (cliVersion !== undefined) {
    if (!VERSION_RE.test(cliVersion)) {
      throw new Error(`invalid --cli-version ${cliVersion}`);
    }
    if (checkout !== undefined) {
      throw new Error('--checkout goes with a <cli-sha>, not --cli-version');
    }
    return { cliVersion, variant };
  }
  return checkout === undefined
    ? { sha: sha as string, variant }
    : { sha: sha as string, checkout, variant };
}

/** The frontmatter, the overview verbatim, then one index line per reference topic. */
export function buildSkillMarkdown(
  overview: string,
  topics: readonly string[] = REFERENCE_TOPICS
): string {
  const index = topics
    .map((slug) => `Topic \`${slug}\` is in \`references/${slug}.md\`.`)
    .join('\n');
  return `---\nname: ${SKILL_NAME}\ndescription: ${JSON.stringify(SKILL_DESCRIPTION)}\n---\n\n${overview}\n${index}\n`;
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

type Runner = (args: string[]) => Promise<string>;

/** Installs a released CLI from npm into a temp dir and runs it on this machine. */
async function releaseRunner(
  version: string
): Promise<{ run: Runner; cleanup: () => Promise<void> }> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'snapshot-cli-')));
  console.log(`Installing supabase@${version} from npm`);
  await exec('npm', [
    'install',
    '--prefix',
    dir,
    '--no-audit',
    '--no-fund',
    '--no-save',
    `supabase@${version}`,
  ]);
  const binary = join(dir, 'node_modules', '.bin', 'supabase');
  return {
    // stdout only: the update notice goes to stderr.
    run: async (args) =>
      (await exec(binary, args, { maxBuffer: 16 * 1024 * 1024 })).stdout,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

/** Builds a supabase/cli revision like `cliRevision` and runs it in a Linux container. */
async function revisionRunner(
  sha: string
): Promise<{ run: Runner; commitSha: string }> {
  const build = await resolveCliBuild(undefined, sha);
  if (!build?.commitSha) {
    throw new Error(`Could not build supabase/cli at ${sha}`);
  }
  if (build.commitSha !== sha && !build.commitSha.startsWith(sha)) {
    throw new Error(
      `Requested CLI revision ${sha} resolved to ${build.commitSha}`
    );
  }
  const path = build.path;
  return {
    commitSha: build.commitSha,
    run: async (args) =>
      (
        await exec(
          'docker',
          [
            'run',
            '--rm',
            '--mount',
            `type=bind,source=${path},target=/cli,readonly`,
            RENDER_IMAGE,
            '/cli/supabase',
            ...args,
          ],
          { maxBuffer: 16 * 1024 * 1024 }
        )
      ).stdout,
  };
}

/**
 * The version string a `cliRevision` build reports, baked in by its build. A
 * checkout run with bun would otherwise report `0.0.0-dev`, which changes the
 * rendered topics' header line.
 */
export const SOURCE_BUILD_VERSION = '0.0.0-automated';

/** Runs a local checkout of `sha` from source with bun, as the source build would print. */
async function checkoutRunner(
  sha: string,
  checkout: string
): Promise<{ run: Runner; commitSha: string }> {
  const head = (
    await exec('git', ['-C', checkout, 'rev-parse', 'HEAD'])
  ).stdout.trim();
  if (head !== sha && !head.startsWith(sha)) {
    throw new Error(`${checkout} is at ${head}, not ${sha}`);
  }
  const dirty = (
    await exec('git', [
      '-C',
      checkout,
      'status',
      '--porcelain',
      '--',
      'apps/cli/src',
    ])
  ).stdout.trim();
  if (dirty) throw new Error(`${checkout} has local changes in apps/cli/src`);
  return {
    commitSha: head,
    run: async (args) =>
      (
        await exec(
          'bun',
          [
            '--define',
            `SUPABASE_CLI_VERSION:${JSON.stringify(SOURCE_BUILD_VERSION)}`,
            'src/main.ts',
            ...args,
          ],
          { cwd: join(checkout, 'apps', 'cli'), maxBuffer: 16 * 1024 * 1024 }
        )
      ).stdout,
  };
}

async function main() {
  const args = parseSnapshotArgs(process.argv.slice(2));
  const { skillDir, snapshotPath } = skillPaths(args.variant);

  let run: Runner;
  let source: { cliSha: string } | { cliVersion: string };
  let cleanup = async () => {};
  if ('cliVersion' in args) {
    const release = await releaseRunner(args.cliVersion);
    run = release.run;
    cleanup = release.cleanup;
    source = { cliVersion: args.cliVersion };
  } else {
    const revision = args.checkout
      ? await checkoutRunner(args.sha, args.checkout)
      : await revisionRunner(args.sha);
    run = revision.run;
    source = { cliSha: revision.commitSha };
  }

  try {
    const reportedVersion = (await run(['--version'])).trim();
    if ('cliVersion' in source && reportedVersion !== source.cliVersion) {
      throw new Error(
        `supabase@${source.cliVersion} reports version ${reportedVersion}`
      );
    }
    const overview = await run(['skill', 'display']);
    const explicitOverview = await run(['skill', 'display', OVERVIEW_TOPIC]);
    if (overview !== explicitOverview) {
      throw new Error(
        '`skill display` and `skill display overview` printed different text'
      );
    }

    const files: Record<string, string> = {
      'SKILL.md': buildSkillMarkdown(overview),
    };
    for (const topic of REFERENCE_TOPICS) {
      files[`references/${topic}.md`] = await run(['skill', 'display', topic]);
    }

    await rm(skillDir, { recursive: true, force: true });
    for (const [file, content] of Object.entries(files)) {
      const target = join(skillDir, file);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
    }

    const snapshot = {
      ...source,
      ...('cliSha' in source ? { cliVersion: reportedVersion } : {}),
      files: Object.fromEntries(
        Object.entries(files).map(([file, content]) => [file, sha256(content)])
      ),
    };
    await writeFile(snapshotPath, `${JSON.stringify(snapshot, null, 2)}\n`);

    console.log(`CLI: ${JSON.stringify(source)} (reports ${reportedVersion})`);
    for (const [file, content] of Object.entries(files)) {
      console.log(
        `${file.padEnd(28)} ${String(Buffer.byteLength(content)).padStart(7)} bytes  ${snapshot.files[file].slice(0, 12)}`
      );
    }
    console.log(`Wrote ${skillDir} and ${snapshotPath}`);
  } finally {
    await cleanup();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await main();
}
