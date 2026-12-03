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

export const CLI_BUILD_BINARIES = ['supabase', 'supabase-go'];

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
  if (!/^[a-f0-9]{40}$/.test(revision)) {
    throw new Error('cliRevision must be a full supabase/cli commit SHA');
  }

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
  const missing = CLI_BUILD_BINARIES.find(
    (binary) => !existsSync(join(path, binary))
  );
  if (missing) {
    throw new Error(
      `CLI build is missing ${join(path, missing)}. Rebuild it with packages/sandbox/build-cli.sh (see CONTRIBUTING.md).`
    );
  }
  return path;
}

async function buildRevision(commitSha: string): Promise<CliBuild> {
  const checkout = realpathSync(mkdtempSync(join(tmpdir(), 'eval-cli-')));
  const removeCheckout = () =>
    rmSync(checkout, { recursive: true, force: true });
  try {
    console.log(`Building supabase/cli at ${commitSha}`);
    await exec('git', ['init', '-q'], { cwd: checkout });
    await exec(
      'git',
      [
        'fetch',
        '--depth=1',
        '--',
        'https://github.com/supabase/cli.git',
        commitSha,
      ],
      { cwd: checkout }
    );
    await exec('git', ['checkout', '--detach', commitSha], {
      cwd: checkout,
    });
    await exec('bash', [buildScript, checkout], {
      maxBuffer: 16 * 1024 * 1024,
    });
    const path = cliBuildPath(checkout);
    process.once('exit', removeCheckout);
    return { path, commitSha };
  } catch (cause) {
    removeCheckout();
    const output =
      cause instanceof Error &&
      'stdout' in cause &&
      typeof cause.stdout === 'string'
        ? cause.stdout.trim().slice(-4000)
        : '';
    throw new Error(
      `Failed to build supabase/cli at ${commitSha}: ${cause instanceof Error ? cause.message : String(cause)}${output ? `\n${output}` : ''}`,
      { cause }
    );
  }
}
