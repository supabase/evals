import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CLI_CALLS_LOG_PATH,
  parseCliCallsLog,
  type CommandResult,
} from '@supabase-evals/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CALL_LOGGER_PATH,
  buildCallLoggerScript,
  withCallLogging,
} from '../src/call-log.js';
import { cliBuildCacheDir, resolveCliBuild } from '../src/cli-build.js';
import type { DockerSandbox } from '../src/docker-sandbox.js';
import { localStackRuntime } from '../src/local-stack-runtime.js';
import { createLifecycleContext, resolveLifecycle } from '../src/supabase.js';

const temps: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'evals-arms-'));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A git checkout holding a fake CLI build, as `pnpm build:cli` leaves one. */
function fakeCliCheckout(marker: string): string {
  const dir = tempDir();
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
  mkdirSync(join(dir, 'apps/cli/dist/eval-linux'), { recursive: true });
  writeFileSync(join(dir, 'apps/cli/dist/eval-linux/supabase'), marker);
  writeFileSync(join(dir, '.gitignore'), 'apps/cli/dist/\n');
  writeFileSync(join(dir, 'marker'), marker);
  git('init', '-q');
  git('add', '.');
  git(
    '-c',
    'user.name=evals',
    '-c',
    'user.email=evals@example.com',
    'commit',
    '-qm',
    marker
  );
  return dir;
}

describe('per-arm CLI sources', () => {
  it('serves a cached revision build from disk without building', () => {
    vi.stubEnv('EVALS_CACHE_DIR', tempDir());
    const sha = 'c'.repeat(40);
    mkdirSync(join(cliBuildCacheDir(), sha), { recursive: true });
    writeFileSync(join(cliBuildCacheDir(), sha, 'supabase'), '');

    // A Promise here would mean a fetch and build started.
    expect(resolveCliBuild(undefined, sha)).toEqual({
      path: join(cliBuildCacheDir(), sha),
      commitSha: sha,
    });
  });

  it('gives two arms with different checkouts different builds', async () => {
    const first = fakeCliCheckout('one');
    const second = fakeCliCheckout('two');
    const a1 = localStackRuntime({ armId: 'a1', cliRepoPath: first });
    const a2 = localStackRuntime({ armId: 'a2', cliRepoPath: second });

    const [one, two] = await Promise.all([
      a1.resolveCliSource!(),
      a2.resolveCliSource!(),
    ]);
    expect(one).toMatchObject({ kind: 'path', sourcePath: first });
    expect(two).toMatchObject({ kind: 'path', sourcePath: second });
    expect(one.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(one.commitSha).not.toBe(two.commitSha);
    expect(one.dirty).toBeUndefined();

    writeFileSync(join(first, 'marker'), 'edited');
    expect(await a1.resolveCliSource!()).toMatchObject({ dirty: true });
  });

  it('rejects an arm id that is not a slug', () => {
    expect(() => localStackRuntime({ armId: 'Arm One' })).toThrow();
  });
});

describe('CLI call log', () => {
  it('turns the wrapper into a logging one and keeps harness calls off the rewrites', () => {
    const wrapper = [
      '#!/bin/bash',
      'REAL=/usr/bin/supabase',
      'if [ "$1" = start ]; then exec "$REAL" start -x vector "${@:2}"; fi',
      'exec "$REAL" "$@"',
    ].join('\n');
    const logging = withCallLogging(wrapper, {
      armId: 'a1',
      nodeBin: '/usr/local/bin/node',
    });
    const lines = logging.split('\n');
    const harnessAt = lines.findIndex((l) => l.includes('EVALS_HARNESS_CALL'));
    const rewriteAt = lines.findIndex((l) => l.includes('start -x vector'));
    expect(harnessAt).toBeGreaterThan(-1);
    expect(harnessAt).toBeLessThan(rewriteAt);
    expect(logging).not.toContain('exec "$REAL"');
    expect(logging).toContain('__evals_run start -x vector "${@:2}"');
    expect(logging).toContain(`${CALL_LOGGER_PATH} 'a1'`);
    expect(() =>
      withCallLogging('#!/bin/bash\n', { armId: 'a1', nodeBin: 'node' })
    ).toThrow(/REAL=/);
  });

  it('logs argv, caller, stderr tail, sqlstate and redacted env', () => {
    const dir = tempDir();
    const log = join(dir, 'calls.jsonl');
    const script = join(dir, 'logger.mjs');
    writeFileSync(
      script,
      buildCallLoggerScript().replace(
        JSON.stringify(CLI_CALLS_LOG_PATH),
        JSON.stringify(log)
      )
    );
    const err = join(dir, 'err');
    writeFileSync(
      err,
      `${'x'.repeat(5000)}\nERROR: relation "notes" does not exist (SQLSTATE 42P01)\n`
    );
    const call = (env: Record<string, string>) =>
      execFileSync(
        process.execPath,
        [
          script,
          'a2',
          '1',
          '2026-01-01T00:00:00.000Z',
          err,
          'db',
          'query',
          '--workdir',
          'app',
        ],
        { cwd: dir, env: { PATH: process.env.PATH, ...env } }
      );
    call({ SUPABASE_ACCESS_TOKEN: 'sbp_secret', SUPABASE_PROFILE: 'evals' });
    call({ EVALS_HARNESS_CALL: '1' });

    const [agent, harness] = parseCliCallsLog(readFileSync(log, 'utf8'));
    expect(agent).toMatchObject({
      argv: ['db', 'query', '--workdir', 'app'],
      exit: 1,
      caller: 'agent',
      armId: 'a2',
      sqlstate: '42P01',
      env: {
        SUPABASE_ACCESS_TOKEN: '<redacted>',
        SUPABASE_PROFILE: 'evals',
        '--workdir': 'app',
      },
    });
    expect(agent.stderrTail.length).toBe(2048);
    expect(agent.stderrTail.endsWith('(SQLSTATE 42P01)\n')).toBe(true);
    expect(harness.caller).toBe('harness');
  });
});

describe('lifecycle hooks', () => {
  function fakeSandbox() {
    const calls: Array<{ command: string; env?: Record<string, string> }> = [];
    const ok: CommandResult = {
      ok: true,
      exitCode: 0,
      stdout: '',
      stderr: '',
    } as CommandResult;
    const sandbox = {
      workdir: '/home/node/workspace',
      runShell: vi.fn(
        async (command: string, options?: { env?: Record<string, string> }) => {
          calls.push({ command, env: options?.env });
          return ok;
        }
      ),
    } as unknown as DockerSandbox;
    return { sandbox, calls };
  }

  it('lays a factory’s hooks over the defaults, and default hooks read its status', async () => {
    const { sandbox, calls } = fakeSandbox();
    const ctx = createLifecycleContext(sandbox, 'a1', undefined);
    const stopped: CommandResult = {
      ok: false,
      exitCode: 1,
      stdout: '',
      stderr: 'not running',
    } as CommandResult;
    const factory = vi.fn(() => ({ status: async () => stopped }));
    const lifecycle = resolveLifecycle(sandbox, ctx, factory);

    expect(factory).toHaveBeenCalledWith(
      expect.objectContaining({
        armId: 'a1',
        workspace: '/home/node/workspace',
      })
    );
    expect(await lifecycle.status()).toBe(stopped);
    // ensureReady sees "not running" from the custom status and does nothing.
    await lifecycle.ensureReady();
    expect(calls).toEqual([]);

    await lifecycle.seed('select 1;');
    expect(calls).toHaveLength(1);
    expect(calls[0].command).toMatch(/\| base64 -d \| supabase db query$/);
    expect(calls[0].env).toEqual({ EVALS_HARNESS_CALL: '1' });
  });

  it('seeds a multi-statement script one `db query` per statement', async () => {
    const { sandbox, calls } = fakeSandbox();
    const lifecycle = resolveLifecycle(
      sandbox,
      createLifecycleContext(sandbox, undefined, undefined)
    );
    await lifecycle.seed(
      "create table t (n int); -- note; here\ninsert into t values (1), (2);\ninsert into t values ($$a;b$$), ('c;d');\n"
    );
    expect(calls).toHaveLength(3);
    expect(calls.every((c) => /\| supabase db query$/.test(c.command))).toBe(
      true
    );
  });

  it('keeps today’s status call without a factory', async () => {
    const { sandbox, calls } = fakeSandbox();
    const lifecycle = resolveLifecycle(
      sandbox,
      createLifecycleContext(sandbox, undefined, undefined)
    );
    await lifecycle.status();
    expect(calls.map((c) => c.command)).toEqual(['supabase status -o json']);
  });
});
