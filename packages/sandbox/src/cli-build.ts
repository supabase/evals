import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

type CliBuild = {
  path: string;
  commitSha?: string;
};

export function resolveCliBuild(
  repoPath: string | undefined,
  revision: string | undefined
): CliBuild | Promise<CliBuild> | undefined {
  if (repoPath) return { path: cliBuildPath(resolve(root, repoPath)) };
  if (!revision) return undefined;

  const cached = builds.get(revision);
  if (cached) return cached;
  const build = buildRevision(revision).catch((error: unknown) => {
    builds.delete(revision);
    throw error;
  });
  builds.set(revision, build);
  return build;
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

    await exec(buildScript, [checkout], {
      maxBuffer: 16 * 1024 * 1024,
    });

    const path = cliBuildPath(checkout);
    process.once('exit', removeCheckout);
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
