import { afterEach, describe, expect, it, vi } from 'vitest';
import * as core from '@supabase-evals/core';
import * as agentEnvironment from '../src/agent-environment.js';
import * as cliBuild from '../src/cli-build.js';
import {
  buildDockerDaemonShimScript,
  buildLocalStackMarker,
  buildLocalStackScoringContext,
  buildSupabaseShimScript,
  localStackRuntime,
  resolveMcpServers,
} from '../src/local-stack-runtime.js';
import type { DockerSandbox } from '../src/docker-sandbox.js';
import type { SupabaseService } from '../src/types.js';

describe('CLI source builds', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('uses the source build for a CLI without an eval pin', async () => {
    vi.stubEnv('SUPABASE_CLI_REPO_PATH', '../cli');
    const resolve = vi.spyOn(cliBuild, 'resolveCliBuild').mockReturnValue({
      path: '/built-cli',
    });
    const create = vi
      .spyOn(agentEnvironment, 'createAgentEnvironment')
      .mockRejectedValue(new Error('stop before starting Docker'));
    const runtime = localStackRuntime({ cliVersion: 'beta', mcpServers: {} });

    await expect(runtime.startSession({ agent: 'codex' })).rejects.toThrow(
      'stop before starting Docker'
    );
    expect(resolve).toHaveBeenCalledWith('../cli', undefined);
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        localStack: expect.objectContaining({ cliBuildPath: '/built-cli' }),
      })
    );
  });

  it('warns and keeps the eval pin', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const resolve = vi.spyOn(cliBuild, 'resolveCliBuild');
    const create = vi
      .spyOn(agentEnvironment, 'createAgentEnvironment')
      .mockRejectedValue(new Error('stop before starting Docker'));
    const runtime = localStackRuntime({
      cliRevision: 'a'.repeat(40),
      mcpServers: {},
    });

    await expect(
      runtime.startSession({ agent: 'codex', cliVersion: '2.109.1' })
    ).rejects.toThrow('stop before starting Docker');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('2.109.1'));
    expect(resolve).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ cliVersion: '2.109.1' })
    );
  });
});

describe('localStackRuntime id', () => {
  it('ids as `local-stack` with no options', () => {
    expect(localStackRuntime().id).toBe('local-stack');
  });

  it('ids as `local-stack` when docker is explicitly the default', () => {
    expect(localStackRuntime({ docker: 'available' }).id).toBe('local-stack');
  });

  it('appends the docker state when it is non-default', () => {
    expect(localStackRuntime({ docker: 'no-daemon' }).id).toBe(
      'local-stack-no-daemon'
    );
    expect(localStackRuntime({ docker: 'absent' }).id).toBe(
      'local-stack-absent'
    );
  });

  it('appends the cliVersion option when set', () => {
    expect(localStackRuntime({ cliVersion: 'beta' }).id).toBe(
      'local-stack-beta'
    );
    expect(localStackRuntime({ cliVersion: '2.109.1' }).id).toBe(
      'local-stack-2.109.1'
    );
  });

  it('combines a non-default cliVersion and docker state', () => {
    expect(localStackRuntime({ cliVersion: 'beta', docker: 'absent' }).id).toBe(
      'local-stack-beta-absent'
    );
  });
});

describe('localStackRuntime env', () => {
  it('accepts a feature flag', () => {
    expect(() =>
      localStackRuntime({ env: { SUPABASE_EXPERIMENTAL_STACK: '1' } })
    ).not.toThrow();
  });

  it('does not change the runtime id', () => {
    expect(
      localStackRuntime({ env: { SUPABASE_EXPERIMENTAL_STACK: '1' } }).id
    ).toBe('local-stack');
  });

  it.each([
    'PATH',
    'HOME',
    'DOCKER_HOST',
    'NPM_CONFIG_PREFIX',
    'SUPABASE_ACCESS_TOKEN',
    'PGSSLMODE',
    'NODE_EXTRA_CA_CERTS',
  ])('rejects the harness-managed name %s', (name) => {
    expect(() => localStackRuntime({ env: { [name]: 'x' } })).toThrow(
      new RegExp(`cannot set ${name}\\b`)
    );
  });

  it('points DOCKER_HOST users at the docker option', () => {
    expect(() => localStackRuntime({ env: { DOCKER_HOST: 'x' } })).toThrow(
      /`docker` option/
    );
  });

  it.each(['1BAD', 'A-B', 'HAS SPACE', ''])(
    'rejects the invalid name %j',
    (name) => {
      expect(() => localStackRuntime({ env: { [name]: 'x' } })).toThrow(
        `${JSON.stringify(name)} is not a valid environment variable name`
      );
    }
  );
});

describe('buildSupabaseShimScript', () => {
  it('emits DOCKER_HOST, the -x start branch for excluded services, and a passthrough exec', () => {
    const excluded: SupabaseService[] = ['gotrue', 'kong'];
    expect(buildSupabaseShimScript('/usr/bin/supabase', excluded)).toEqual(
      [
        '#!/bin/bash',
        'export DOCKER_HOST=tcp://127.0.0.1:1',
        "REAL='/usr/bin/supabase'",
        'if [ "$1" = "start" ]; then shift; exec "$REAL" start "$@" -x gotrue,kong; fi',
        'exec "$REAL" "$@"',
      ].join('\n')
    );
  });

  it('omits the start branch entirely when no services are excluded', () => {
    expect(
      buildSupabaseShimScript('/usr/bin/supabase', [])
    ).toMatchInlineSnapshot(`
      "#!/bin/bash
      export DOCKER_HOST=tcp://127.0.0.1:1
      REAL='/usr/bin/supabase'
      exec "$REAL" "$@""
    `);
  });

  it('always ends with exec "$REAL" "$@" regardless of exclusions', () => {
    const excluded: SupabaseService[] = ['gotrue', 'kong'];
    const script = buildSupabaseShimScript('/usr/bin/supabase', excluded);
    expect(script.endsWith('exec "$REAL" "$@"')).toBe(true);
  });

  it('single-quotes a realBin containing a single quote safely for the shell', () => {
    const script = buildSupabaseShimScript("/usr/local/it's/bin/supabase", []);
    expect(script).toContain(`REAL='/usr/local/it'\\''s/bin/supabase'`);
  });

  it('single-quotes a realBin containing $, backtick, and " safely for the shell', () => {
    const realBin = '/usr/local/$(whoami)/`id`/"bin"/supabase';
    const script = buildSupabaseShimScript(realBin, []);
    const realLine = script
      .split('\n')
      .find((line) => line.startsWith('REAL='));
    expect(realLine).toBe('REAL=\'/usr/local/$(whoami)/`id`/"bin"/supabase\'');
  });
});

describe('buildDockerDaemonShimScript', () => {
  const dockerVersion = 'Docker version 20.10.24+dfsg1, build 297e128';

  it('echoes the captured version string verbatim for --version/-v and exits 0, otherwise fails as unreachable', () => {
    expect(buildDockerDaemonShimScript(dockerVersion)).toMatchInlineSnapshot(`
      "#!/bin/bash
      case "$1" in
        --version|-v) echo 'Docker version 20.10.24+dfsg1, build 297e128'; exit 0 ;;
      esac
      echo "Cannot connect to the Docker daemon at tcp://127.0.0.1:1. Is the docker daemon running?" >&2
      exit 1"
    `);
  });

  it('single-quotes a version string containing a single quote safely for the shell', () => {
    const script = buildDockerDaemonShimScript(
      "Docker version 'weird', build x"
    );
    const versionLine = script
      .split('\n')
      .find((line) => line.includes('--version|-v'));
    expect(versionLine).toBe(
      `  --version|-v) echo 'Docker version '\\''weird'\\'', build x'; exit 0 ;;`
    );
  });
});

describe('resolveMcpServers', () => {
  afterEach(() => vi.restoreAllMocks());
  // The Docker-less session path resolves its MCP map through this same
  // helper rather than hardcoding a docs-only server, so an experiment's
  // explicit wiring survives in a sandbox with no Docker. `hosted` is always
  // undefined there, which is the case pinned here.
  it('returns an explicit mcpServers map untouched', async () => {
    const explicit = {
      custom: { command: 'node', args: ['server.js'] },
    };
    await expect(
      resolveMcpServers({ mcpServers: explicit }, undefined)
    ).resolves.toEqual({ mcpServers: explicit });
  });

  it('honours an explicit empty map, disabling MCP entirely', async () => {
    await expect(
      resolveMcpServers({ mcpServers: {} }, undefined)
    ).resolves.toEqual({ mcpServers: {} });
  });

  function mockServer() {
    const config = {
      type: 'http' as const,
      url: 'http://127.0.0.1:4321/mcp',
      headers: { Authorization: 'Bearer t' },
    };
    const cleanup = vi.fn(async () => {});
    const repoSources = {
      'supabase/mcp': { revision: 'feature/docs', commitSha: 'a'.repeat(40) },
    };
    const createConfig = vi.fn(async () => ({ config, cleanup, repoSources }));
    const server = vi
      .spyOn(core, 'supabaseMcpServer')
      .mockReturnValue({ name: 'supabase', createConfig });
    return { config, cleanup, repoSources, createConfig, server };
  }

  it('starts a docs-only server that sandboxed agents can reach', async () => {
    const { config, cleanup, repoSources, createConfig, server } = mockServer();
    await expect(
      resolveMcpServers({ mcpRevision: 'feature/docs' })
    ).resolves.toEqual({
      mcpServers: { supabase: config },
      repoSources,
      cleanup,
    });
    expect(server).toHaveBeenCalledWith({
      features: ['docs'],
      revision: 'feature/docs',
    });
    expect(createConfig).toHaveBeenCalledWith({ hostname: '0.0.0.0' });
  });

  it('points platform features at the hosted project', async () => {
    const { createConfig } = mockServer();
    await resolveMcpServers({ mcpFeatures: ['docs', 'database'] }, {
      port: 5000,
      accessToken: 'sbp_t',
    } as Parameters<typeof resolveMcpServers>[1]);
    expect(createConfig).toHaveBeenCalledWith({
      apiUrl: 'http://127.0.0.1:5000',
      accessToken: 'sbp_t',
      hostname: '0.0.0.0',
    });
  });
});

describe('buildLocalStackMarker', () => {
  it('includes the env when it has entries', () => {
    const marker = buildLocalStackMarker('available', '2.109.1', 0, undefined, {
      SUPABASE_EXPERIMENTAL_STACK: '1',
    });
    expect(marker.env).toEqual({ SUPABASE_EXPERIMENTAL_STACK: '1' });
  });

  it('omits the env when unset', () => {
    const marker = buildLocalStackMarker('available', '2.109.1', 0);
    expect(JSON.parse(JSON.stringify(marker))).not.toHaveProperty('env');
  });

  it('omits the env when empty', () => {
    const marker = buildLocalStackMarker('absent', '2.109.1', 0, 'beta', {});
    expect(JSON.parse(JSON.stringify(marker))).not.toHaveProperty('env');
  });
});

describe('buildLocalStackScoringContext environmentMarker', () => {
  /** A DockerSandbox stub whose readRootFile returns/throws as configured. */
  function fakeSandbox(readRootFile: DockerSandbox['readRootFile']) {
    return {
      workdir: '/tmp/sandbox-x',
      readRootFile,
    } as unknown as DockerSandbox;
  }

  for (const docker of ['available', 'no-daemon', 'absent'] as const) {
    it(`parses a well-formed marker for docker: ${docker}`, async () => {
      const marker = {
        runtime: 'local-stack',
        cliVersion: '2.109.1',
        docker,
        sessionStartedMs: 1_700_000_000_000,
      };
      const readRootFile = vi.fn().mockResolvedValue(JSON.stringify(marker));
      const ctx = buildLocalStackScoringContext(fakeSandbox(readRootFile));
      await expect(ctx.environmentMarker()).resolves.toEqual(marker);
    });
  }

  it('includes an optional channel when present', async () => {
    const marker = {
      runtime: 'local-stack',
      channel: 'beta',
      cliVersion: '2.109.1',
      docker: 'available',
      sessionStartedMs: 1_700_000_000_000,
    };
    const readRootFile = vi.fn().mockResolvedValue(JSON.stringify(marker));
    const ctx = buildLocalStackScoringContext(fakeSandbox(readRootFile));
    await expect(ctx.environmentMarker()).resolves.toEqual(marker);
  });

  it('includes the experiment env when present', async () => {
    const marker = {
      runtime: 'local-stack',
      cliVersion: '2.109.1',
      docker: 'available',
      env: { SUPABASE_EXPERIMENTAL_STACK: '1' },
      sessionStartedMs: 1_700_000_000_000,
    };
    const readRootFile = vi.fn().mockResolvedValue(JSON.stringify(marker));
    const ctx = buildLocalStackScoringContext(fakeSandbox(readRootFile));
    await expect(ctx.environmentMarker()).resolves.toEqual(marker);
  });

  it.each([
    ['a non-string value', { SUPABASE_EXPERIMENTAL_STACK: 1 }],
    ['an array', ['SUPABASE_EXPERIMENTAL_STACK=1']],
    ['a string', 'SUPABASE_EXPERIMENTAL_STACK=1'],
    ['null', null],
  ])('rejects an env that is %s', async (_label, env) => {
    const readRootFile = vi.fn().mockResolvedValue(
      JSON.stringify({
        runtime: 'local-stack',
        cliVersion: '2.109.1',
        docker: 'available',
        env,
        sessionStartedMs: 0,
      })
    );
    const ctx = buildLocalStackScoringContext(fakeSandbox(readRootFile));
    await expect(ctx.environmentMarker()).resolves.toBeUndefined();
  });

  it('reads the marker as root, not through exec or resolveSandboxPath', async () => {
    const readRootFile = vi.fn().mockResolvedValue(
      JSON.stringify({
        runtime: 'local-stack',
        cliVersion: '2.109.1',
        docker: 'available',
        sessionStartedMs: 0,
      })
    );
    const ctx = buildLocalStackScoringContext(fakeSandbox(readRootFile));
    await ctx.environmentMarker();
    expect(readRootFile).toHaveBeenCalledWith(
      '/tmp/supabase-eval-runtime.json'
    );
  });

  it('is undefined when no marker was written', async () => {
    const readRootFile = vi
      .fn()
      .mockRejectedValue(new Error('cat: No such file or directory'));
    const ctx = buildLocalStackScoringContext(fakeSandbox(readRootFile));
    await expect(ctx.environmentMarker()).resolves.toBeUndefined();
  });

  it('is undefined for malformed JSON rather than throwing', async () => {
    const readRootFile = vi.fn().mockResolvedValue('not json');
    const ctx = buildLocalStackScoringContext(fakeSandbox(readRootFile));
    await expect(ctx.environmentMarker()).resolves.toBeUndefined();
  });

  it('is undefined for a well-formed but wrong-shaped payload', async () => {
    const readRootFile = vi
      .fn()
      .mockResolvedValue(JSON.stringify({ runtime: 'not-local-stack' }));
    const ctx = buildLocalStackScoringContext(fakeSandbox(readRootFile));
    await expect(ctx.environmentMarker()).resolves.toBeUndefined();
  });

  it('rejects an invalid docker value instead of casting it through', async () => {
    const readRootFile = vi.fn().mockResolvedValue(
      JSON.stringify({
        runtime: 'local-stack',
        cliVersion: '2.109.1',
        docker: 'forged',
        sessionStartedMs: 0,
      })
    );
    const ctx = buildLocalStackScoringContext(fakeSandbox(readRootFile));
    await expect(ctx.environmentMarker()).resolves.toBeUndefined();
  });

  it('caches the marker instead of re-reading on every call', async () => {
    const readRootFile = vi.fn().mockResolvedValue(
      JSON.stringify({
        runtime: 'local-stack',
        cliVersion: '2.109.1',
        docker: 'available',
        sessionStartedMs: 0,
      })
    );
    const ctx = buildLocalStackScoringContext(fakeSandbox(readRootFile));
    await ctx.environmentMarker();
    await ctx.environmentMarker();
    expect(readRootFile).toHaveBeenCalledTimes(1);
  });
});
