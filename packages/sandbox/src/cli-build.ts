import { execFile, execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('../../../', import.meta.url));
const buildScript = fileURLToPath(new URL('../build-cli.sh', import.meta.url));
const builds = new Map<string, Promise<CliBuild>>();

/** Binaries in a CLI build; revisions before supabase/cli#6609 also ship `supabase-go`. */
export function cliBuildBinaries(path: string): string[] {
  return existsSync(join(path, 'supabase-go'))
    ? ['supabase', 'supabase-go']
    : ['supabase'];
}

export type CliBuild = {
  path: string;
  commitSha?: string;
  /** Set for a checkout build when `git status --porcelain` is non-empty. */
  dirty?: boolean;
};

const FULL_SHA_RE = /^[0-9a-f]{40}$/;

/** `$EVALS_CACHE_DIR/cli-builds`, default `~/.cache/evals/cli-builds`: revision builds keyed by commit SHA. */
export function cliBuildCacheDir(): string {
  const base =
    process.env.EVALS_CACHE_DIR?.trim() || join(homedir(), '.cache', 'evals');
  return join(base, 'cli-builds');
}

/**
 * A checkout's build, or a revision's (built once per SHA and kept on disk).
 * `repoPath` wins over `revision`.
 */
export function resolveCliBuild(
  repoPath: string | undefined,
  revision: string | undefined
): CliBuild | Promise<CliBuild> | undefined {
  if (repoPath) {
    const checkout = resolve(root, repoPath);
    return { path: cliBuildPath(checkout), ...checkoutState(checkout) };
  }
  if (!revision) return undefined;

  const cached = builds.get(revision);
  if (cached) return cached;
  if (FULL_SHA_RE.test(revision)) {
    const path = cachedBuildPath(revision);
    if (path) return { path, commitSha: revision };
  }
  const build = buildRevision(revision).catch((error: unknown) => {
    builds.delete(revision);
    throw error;
  });
  builds.set(revision, build);
  return build;
}

function checkoutState(checkout: string): {
  commitSha?: string;
  dirty?: boolean;
} {
  try {
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', checkout, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    const commitSha = git('rev-parse', 'HEAD');
    return git('status', '--porcelain')
      ? { commitSha, dirty: true }
      : { commitSha };
  } catch {
    // Not a git checkout: the build still runs, it just has no SHA to record.
    return {};
  }
}

function cachedBuildPath(commitSha: string): string | undefined {
  const path = join(cliBuildCacheDir(), commitSha);
  return existsSync(join(path, 'supabase')) ? path : undefined;
}

// Copy to a sibling temp dir, then rename, so a reader never sees a partial build.
function storeBuild(commitSha: string, built: string): string {
  const dir = cliBuildCacheDir();
  mkdirSync(dir, { recursive: true });
  const staging = mkdtempSync(join(dir, `.${commitSha}-`));
  try {
    for (const binary of cliBuildBinaries(built)) {
      cpSync(join(built, binary), join(staging, binary));
    }
    const path = join(dir, commitSha);
    try {
      renameSync(staging, path);
    } catch (error) {
      // Another process stored the same SHA first.
      if (!cachedBuildPath(commitSha)) throw error;
    }
    return path;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

function cliBuildPath(checkout: string): string {
  const path = join(checkout, 'apps/cli/dist/eval-linux');
  const binary = join(path, 'supabase');
  if (!existsSync(binary)) {
    throw new Error(
      `CLI build is missing ${binary}. Run pnpm build:cli from the evals repo root (see CONTRIBUTING.md).`
    );
  }
  return path;
}

async function buildRevision(revision: string): Promise<CliBuild> {
  const checkout = realpathSync(mkdtempSync(join(tmpdir(), 'eval-cli-')));
  const removeCheckout = () =>
    rmSync(checkout, { recursive: true, force: true });

  try {
    await exec('git', ['check-ref-format', '--allow-onelevel', revision]);
    console.log(`Building supabase/cli at ${revision}`);

    const gitOptions = { cwd: checkout };
    const fetchArgs = [
      'fetch',
      '--depth=1',
      '--',
      'https://github.com/supabase/cli.git',
      revision,
    ];
    await exec('git', ['init', '-q'], gitOptions);
    await exec('git', fetchArgs, gitOptions);
    await exec('git', ['checkout', '--detach', 'FETCH_HEAD'], gitOptions);

    const { stdout } = await exec('git', ['rev-parse', 'HEAD'], gitOptions);
    const commitSha = stdout.trim();
    console.log(`Resolved CLI revision ${revision} to ${commitSha}`);

    const cachedPath = cachedBuildPath(commitSha);
    if (cachedPath) {
      removeCheckout();
      return { path: cachedPath, commitSha };
    }

    await exec(buildScript, [checkout], {
      maxBuffer: 16 * 1024 * 1024,
    });

    const path = storeBuild(commitSha, cliBuildPath(checkout));
    removeCheckout();
    return { path, commitSha };
  } catch (cause) {
    removeCheckout();

    const message = cause instanceof Error ? cause.message : String(cause);
    const stdout =
      cause instanceof Error && 'stdout' in cause ? cause.stdout : undefined;
    const output = typeof stdout === 'string' ? stdout.trim().slice(-4000) : '';

    throw new Error(
      `Failed to build supabase/cli at ${revision}: ${message}${output ? `\n${output}` : ''}`,
      { cause }
    );
  }
}
