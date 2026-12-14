import { APIError, Sandbox } from '@vercel/sandbox';
import { AbortError } from 'p-retry';
import { resolveCliVersion, type CliChannel } from '@supabase-evals/sandbox';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  agentEnvironment,
  BROKERED_KEY_PLACEHOLDER,
  BROKERED_KEYS,
  brokeredNetworkPolicy,
  cleanupSandbox,
  downloadResults,
  finalizeResult,
  FORWARDED_ENV_NAMES,
  isRetryableSandboxCreateError,
  isTerminalSandboxCreateError,
  packWorkspaceScript,
  parsePairs,
  requiredCliChannels,
  resolveChannelPins,
  runBounded,
  runPairOnce,
  SANDBOX_VCPU_QUOTA,
  createTrackedSandbox,
  installShutdownHandlers,
  resetShutdownStateForTests,
  stopLiveSandboxes,
  tagValue,
  trackSandbox,
  expandJobs,
  type EvalPair,
  sparkWarpMdm,
  VcpuPacer,
  VcpuQuotaStats,
  isRateLimitedTooOften,
  vcpuQuotaReport,
} from './run-vercel-evals.js';

vi.mock('@supabase-evals/sandbox', () => ({ resolveCliVersion: vi.fn() }));

const BROKERED_NAMES = BROKERED_KEYS.map(({ name }) => name);

it('escapes credentials as XML text in the WARP configuration', () => {
  expect(sparkWarpMdm('client<&>', 'secret<&>')).toContain(
    '<key>auth_client_id</key><string>client&lt;&amp;&gt;</string>'
  );
  expect(sparkWarpMdm('client<&>', 'secret<&>')).toContain(
    '<key>auth_client_secret</key><string>secret&lt;&amp;&gt;</string>'
  );
});

describe('runPairOnce sandbox create', () => {
  const options = {
    pair: {
      eval_id: 'eval-1',
      experiment: 'experiment-1',
      eval_suite: 'spark',
    },
    pairs: [],
    revision: 'test',
    repoUrl: 'https://github.com/supabase/evals',
    outputDir: '/tmp/unused-spark-results',
    runs: 1,
    timeoutSec: 1,
    concurrency: 1,
    vcpus: 1,
    attempt: 1,
    run: 1,
    pins: {},
  };
  const credentials = { token: 'test', teamId: 'test', projectId: 'test' };

  beforeEach(() => {
    for (const name of BROKERED_NAMES) vi.stubEnv(name, '');
    vi.stubEnv('SPARK_API_URL', 'https://control.example');
    vi.stubEnv('CLOUDFLARE_WARP_CLIENT_ID', 'test.access');
    vi.stubEnv('CLOUDFLARE_WARP_CLIENT_SECRET', 'test');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each(['unauthorized Sandbox', 'missing credentials'])(
    'aborts %s without retrying',
    async (reason) => {
      if (reason === 'missing credentials')
        vi.stubEnv('CLOUDFLARE_WARP_CLIENT_SECRET', '');
      const create = vi
        .spyOn(Sandbox, 'create')
        .mockRejectedValue(new APIError(new Response(null, { status: 401 })));
      await expect(runPairOnce(options, credentials)).rejects.toBeInstanceOf(
        AbortError
      );
      expect(create).toHaveBeenCalledTimes(
        reason === 'missing credentials' ? 0 : 1
      );
    }
  );

  it('paces the retry from the quota headers of a 429', async () => {
    vi.useFakeTimers();
    try {
      // Idle past the hold so the shared pacer starts from a full bucket.
      await vi.advanceTimersByTimeAsync(SANDBOX_VCPU_QUOTA.holdMs);
      const postedAt: number[] = [];
      const otherAt: number[] = [];
      vi.stubGlobal('fetch', async (url: string) => {
        if (!url.endsWith('/v3/sandboxes')) {
          otherAt.push(Date.now());
          return new Response(null, { status: 200 });
        }
        postedAt.push(Date.now());
        return postedAt.length === 1
          ? new Response(null, {
              status: 429,
              headers: {
                'Retry-After': '1',
                'X-RateLimit-Limit': '60',
                'X-RateLimit-Remaining': '-60',
              },
            })
          : new Response(null, { status: 401 });
      });
      vi.spyOn(Sandbox, 'create').mockImplementation(async (params) => {
        // Other API calls share the SDK client's fetch but skip the pacer.
        await params!.fetch!('https://vercel.com/api/v3/sandboxes/sb_1/cmd', {
          method: 'POST',
        });
        const response = await params!.fetch!(
          'https://vercel.com/api/v3/sandboxes',
          { method: 'POST' }
        );
        throw new APIError(response);
      });
      const start = Date.now();
      const run = expect(
        runPairOnce(options, credentials)
      ).rejects.toBeInstanceOf(AbortError);
      await vi.advanceTimersByTimeAsync(2 * MINUTE);
      await run;

      // At 60/min the 1 vCPU retry waits out the 60 vCPU deficit plus a 12 vCPU reserve.
      expect(postedAt).toHaveLength(2);
      expect(postedAt[0]).toBe(start);
      expect(postedAt[1] - start).toBeGreaterThanOrEqual(73_000);
      expect(postedAt[1] - start).toBeLessThanOrEqual(73_002);
      // Only the Retry-After wait (1-1.4s) delays the second command call.
      expect(otherAt).toHaveLength(2);
      expect(otherAt[1] - start).toBeLessThan(2_000);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

describe('agentEnvironment', () => {
  const originalValues = new Map<string, string | undefined>();

  beforeEach(() => {
    for (const name of [...BROKERED_NAMES, ...FORWARDED_ENV_NAMES]) {
      originalValues.set(name, process.env[name]);
      delete process.env[name];
    }
  });

  afterEach(() => {
    for (const [name, value] of originalValues) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('writes key placeholders and forwards CLI pins', () => {
    for (const name of [...BROKERED_NAMES, ...FORWARDED_ENV_NAMES]) {
      process.env[name] = `${name}-value`;
    }

    const env = agentEnvironment();
    const lines = env.split('\n');
    for (const { name, placeholder } of BROKERED_KEYS) {
      expect(lines).toContain(
        `${name}=${placeholder ?? BROKERED_KEY_PLACEHOLDER}`
      );
      expect(env).not.toContain(`${name}-value`);
    }
    for (const name of FORWARDED_ENV_NAMES) {
      expect(lines).toContain(`${name}=${name}-value`);
    }
  });

  it('writes a token-shaped placeholder for the staging access token', () => {
    process.env.SUPABASE_EVALS_STAGING_ACCESS_TOKEN = 'real-staging-token';

    const env = agentEnvironment();

    expect(env).toBe(
      `SUPABASE_EVALS_STAGING_ACCESS_TOKEN=sbp_${'0'.repeat(40)}`
    );
    expect(env).not.toContain('real-staging-token');
  });

  it('omits the CLI channel pins when unset', () => {
    process.env.ANTHROPIC_API_KEY = 'anthropic-value';

    const env = agentEnvironment();
    expect(env).toBe(`ANTHROPIC_API_KEY=${BROKERED_KEY_PLACEHOLDER}`);
    expect(env).not.toContain('SUPABASE_CLI_STABLE_VERSION');
    expect(env).not.toContain('SUPABASE_CLI_BETA_VERSION');
    expect(env).not.toContain('SUPABASE_CLI_NEXT_VERSION');
  });

  it('prefers an explicit pin over the same-named process.env value', () => {
    process.env.SUPABASE_CLI_STABLE_VERSION = 'env-value';

    const env = agentEnvironment({
      SUPABASE_CLI_STABLE_VERSION: 'pinned-value',
    });

    expect(env).toContain('SUPABASE_CLI_STABLE_VERSION=pinned-value');
    expect(env).not.toContain('env-value');
  });

  it('shares one pin value across multiple .env writes, simulating a two-job fan-out', () => {
    const pins = {
      SUPABASE_CLI_STABLE_VERSION: '2.117.0',
      SUPABASE_CLI_BETA_VERSION: '2.118.0-beta.5',
      SUPABASE_CLI_NEXT_VERSION: '3.0.0-next.2',
    };

    const jobOneEnv = agentEnvironment(pins);
    const jobTwoEnv = agentEnvironment(pins);

    expect(jobOneEnv).toBe(jobTwoEnv);
    expect(jobOneEnv).toContain('SUPABASE_CLI_STABLE_VERSION=2.117.0');
    expect(jobOneEnv).toContain('SUPABASE_CLI_BETA_VERSION=2.118.0-beta.5');
    expect(jobOneEnv).toContain('SUPABASE_CLI_NEXT_VERSION=3.0.0-next.2');
  });
});

describe('FORWARDED_ENV_NAMES', () => {
  // Extra guard against forwarding a raw provider key. Not a complete check.
  it('forwards no API keys', () => {
    expect(
      FORWARDED_ENV_NAMES.filter((name) => name.endsWith('_API_KEY'))
    ).toEqual([]);
  });
});

describe('brokeredNetworkPolicy', () => {
  const originalValues = new Map<string, string | undefined>();

  beforeEach(() => {
    for (const name of BROKERED_NAMES) {
      originalValues.set(name, process.env[name]);
      delete process.env[name];
    }
  });

  afterEach(() => {
    for (const [name, value] of originalValues) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('injects configured keys, pins Host, and allows other traffic', () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant';
    process.env.OPENAI_API_KEY = 'sk-openai';

    expect(brokeredNetworkPolicy()).toEqual({
      allow: {
        '*': [],
        'api.anthropic.com': [
          {
            transform: [
              { headers: { host: 'api.anthropic.com', 'x-api-key': 'sk-ant' } },
            ],
          },
        ],
        'api.openai.com': [
          {
            transform: [
              {
                headers: {
                  host: 'api.openai.com',
                  authorization: 'Bearer sk-openai',
                },
              },
            ],
          },
        ],
      },
    });
  });
});

describe('brokeredNetworkPolicy staging token', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('injects the staging token on api.supabase.green', () => {
    vi.stubEnv('SUPABASE_EVALS_STAGING_ACCESS_TOKEN', 'sbp_real');

    const policy = brokeredNetworkPolicy();

    expect(policy).toMatchObject({ allow: expect.any(Object) });
    expect(
      (policy as { allow: Record<string, unknown> }).allow['api.supabase.green']
    ).toEqual([
      {
        transform: [
          {
            headers: {
              host: 'api.supabase.green',
              authorization: 'Bearer sbp_real',
            },
          },
        ],
      },
    ]);
  });
});

describe('resolveChannelPins', () => {
  const STABLE_ENV = 'SUPABASE_CLI_STABLE_VERSION';
  const BETA_ENV = 'SUPABASE_CLI_BETA_VERSION';
  const NEXT_ENV = 'SUPABASE_CLI_NEXT_VERSION';
  const BOTH_CHANNELS = new Set<CliChannel>(['stable', 'beta']);
  const originalValues = new Map<string, string | undefined>();

  beforeEach(() => {
    for (const name of [STABLE_ENV, BETA_ENV, NEXT_ENV]) {
      originalValues.set(name, process.env[name]);
      delete process.env[name];
    }
    vi.mocked(resolveCliVersion).mockReset();
  });

  afterEach(() => {
    for (const [name, value] of originalValues) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('resolves only the requested channels and returns a pin every job can share', async () => {
    vi.mocked(resolveCliVersion).mockImplementation(async (channel) =>
      channel === 'stable' ? '2.117.0' : '2.118.0-beta.5'
    );

    const pins = await resolveChannelPins(BOTH_CHANNELS);

    expect(resolveCliVersion).toHaveBeenCalledTimes(2);
    expect(resolveCliVersion).toHaveBeenCalledWith('stable');
    expect(resolveCliVersion).toHaveBeenCalledWith('beta');

    // Two fanned-out jobs writing their own .env from the same pins object
    // must get the identical value the resolver was called once for.
    const jobOneEnv = agentEnvironment(pins);
    const jobTwoEnv = agentEnvironment(pins);
    expect(jobOneEnv).toBe(jobTwoEnv);
    expect(jobOneEnv).toContain(`${STABLE_ENV}=2.117.0`);
    expect(jobOneEnv).toContain(`${BETA_ENV}=2.118.0-beta.5`);
  });

  it('resolves only stable when that is the only requested channel, never calling resolveCliVersion with beta', async () => {
    vi.mocked(resolveCliVersion).mockImplementation(async (channel) =>
      channel === 'stable' ? '2.117.0' : '2.118.0-beta.5'
    );

    const pins = await resolveChannelPins(new Set<CliChannel>(['stable']));

    expect(pins).toEqual({ [STABLE_ENV]: '2.117.0' });
    expect(resolveCliVersion).toHaveBeenCalledTimes(1);
    expect(resolveCliVersion).not.toHaveBeenCalledWith('beta');
  });

  it('resolves the next channel into its own env pin', async () => {
    vi.mocked(resolveCliVersion).mockResolvedValue('3.0.0-next.2');

    const pins = await resolveChannelPins(new Set<CliChannel>(['next']));

    expect(pins).toEqual({ [NEXT_ENV]: '3.0.0-next.2' });
    expect(resolveCliVersion).toHaveBeenCalledWith('next');
  });

  it('does no network work for an empty channel set', async () => {
    const pins = await resolveChannelPins(new Set());

    expect(pins).toEqual({});
    expect(resolveCliVersion).not.toHaveBeenCalled();
  });

  it('uses an already-set env var verbatim without calling the resolver', async () => {
    process.env[STABLE_ENV] = '9.9.9';
    vi.mocked(resolveCliVersion).mockImplementation(
      async () => '2.118.0-beta.5'
    );

    const pins = await resolveChannelPins(BOTH_CHANNELS);

    expect(pins[STABLE_ENV]).toBe('9.9.9');
    expect(resolveCliVersion).toHaveBeenCalledTimes(1);
    expect(resolveCliVersion).toHaveBeenCalledWith('beta');
  });

  it('propagates a resolution failure rather than swallowing it', async () => {
    vi.mocked(resolveCliVersion).mockRejectedValue(
      new Error('npm unreachable')
    );

    await expect(
      resolveChannelPins(new Set<CliChannel>(['stable']))
    ).rejects.toThrow('npm unreachable');
  });

  it('treats a blank or whitespace-only env var as unset, resolving it instead', async () => {
    process.env[STABLE_ENV] = '   ';
    vi.mocked(resolveCliVersion).mockImplementation(async () => '2.117.0');

    const pins = await resolveChannelPins(new Set<CliChannel>(['stable']));

    expect(pins[STABLE_ENV]).toBe('2.117.0');
    expect(resolveCliVersion).toHaveBeenCalledWith('stable');
  });
});

describe('requiredCliChannels', () => {
  const pair = (overrides: Partial<EvalPair> = {}): EvalPair => ({
    eval_id: 'eval-1',
    experiment: 'experiment-1',
    eval_suite: 'benchmark',
    ...overrides,
  });

  it('resolves only the channel a stable-tagged experiment declares', async () => {
    const loadExperimentConfig = vi.fn(async () => ({
      localStack: { cliChannel: 'stable' as const },
    }));

    const channels = await requiredCliChannels([pair()], {
      loadEvalMetadata: () => ({ cliVersion: undefined }),
      loadExperimentConfig,
    });

    expect(channels).toEqual(new Set(['stable']));
  });

  it('resolves nothing when no experiment in the pair set declares a channel', async () => {
    const loadExperimentConfig = vi.fn(async () => ({}));

    const channels = await requiredCliChannels(
      [pair(), pair({ eval_id: 'eval-2', experiment: 'experiment-2' })],
      {
        loadEvalMetadata: () => ({ cliVersion: undefined }),
        loadExperimentConfig,
      }
    );

    expect(channels.size).toBe(0);
  });

  it("an eval's pinned cliVersion contributes no channel, even when its experiment declares one", async () => {
    const loadExperimentConfig = vi.fn(async () => ({
      localStack: { cliChannel: 'beta' as const },
    }));

    const channels = await requiredCliChannels([pair()], {
      loadEvalMetadata: () => ({ cliVersion: '2.109.1' }),
      loadExperimentConfig,
    });

    expect(channels.size).toBe(0);
    expect(loadExperimentConfig).not.toHaveBeenCalled();
  });

  it('unions channels across pairs without resolving an experiment config twice', async () => {
    const loadExperimentConfig = vi.fn(async () => ({
      localStack: { cliChannel: 'beta' as const },
    }));

    const channels = await requiredCliChannels(
      [pair(), pair({ eval_id: 'eval-2' })],
      {
        loadEvalMetadata: () => ({ cliVersion: undefined }),
        loadExperimentConfig,
      }
    );

    expect(channels).toEqual(new Set(['beta']));
    expect(loadExperimentConfig).toHaveBeenCalledTimes(1);
  });

  it('throws naming an experiment that cannot be resolved to a config', async () => {
    await expect(
      requiredCliChannels([pair({ experiment: 'ghost' })], {
        loadEvalMetadata: () => ({ cliVersion: undefined }),
        loadExperimentConfig: async () => {
          throw new Error('no experiment config found for "ghost"');
        },
      })
    ).rejects.toThrow('no experiment config found for "ghost"');
  });
});

describe('Vercel eval controller', () => {
  it('bounds concurrent work and lets independent failures settle', async () => {
    let active = 0;
    let maximum = 0;
    const results = await runBounded([1, 2, 3, 4], 2, async (item) => {
      active += 1;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      if (item === 2) throw new Error('terminal');
      return item;
    });

    expect(maximum).toBe(2);
    expect(results.map((result) => result.status)).toEqual([
      'fulfilled',
      'rejected',
      'fulfilled',
      'fulfilled',
    ]);
  });

  it('sanitizes Sandbox names and tags to the allowed charset', () => {
    expect(tagValue('openai-gpt-5.4-nano')).toBe('openai-gpt-5-4-nano');
    expect(tagValue('Build CLI / Bootstrap App!')).toBe(
      'build-cli-bootstrap-app-'
    );
    expect(tagValue('a'.repeat(100))).toHaveLength(64);
  });

  it('validates pair input before starting Sandboxes', () => {
    expect(
      parsePairs(
        JSON.stringify([
          {
            eval_id: 'eval-1',
            experiment: 'experiment-1',
            eval_suite: 'benchmark',
          },
        ])
      )
    ).toHaveLength(1);
    expect(() => parsePairs('[{"eval_id":"eval-1"}]')).toThrow(
      'each pair must contain'
    );
  });

  it('packs an archive whether or not the eval left a workspace', () => {
    const temporary = mkdtempSync(join(tmpdir(), 'vercel-eval-pack-'));

    try {
      for (const [name, createWorkspace] of [
        ['with-workspace', true],
        ['no-workspace', false],
      ] as const) {
        const workspace = join(temporary, name, 'workspace');
        const archive = join(temporary, `${name}.tgz`);
        if (createWorkspace) {
          mkdirSync(workspace, { recursive: true });
          writeFileSync(join(workspace, 'agent-output.txt'), 'hello');
        }

        execFileSync('sh', ['-c', packWorkspaceScript(workspace, archive)]);

        const listing = execFileSync('tar', ['-tzf', archive], {
          encoding: 'utf8',
        });
        expect(listing.includes('agent-output.txt')).toBe(createWorkspace);
      }
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });

  it('downloads only sanitized JSON for Spark, never workspace or session archives', async () => {
    const downloadFile = vi.fn().mockResolvedValue('downloaded');
    const result = await downloadResults(
      { downloadFile },
      { eval_id: 'eval-1', experiment: 'experiment-1', eval_suite: 'spark' },
      1,
      '/tmp/unused-spark-results',
      '/vercel/evals'
    );
    expect(downloadFile).toHaveBeenCalledExactlyOnceWith(
      {
        path: '/vercel/evals/results/spark/experiment-1/eval-1/run-1/result.json',
      },
      { path: result.partialPath },
      { mkdirRecursive: true }
    );
    expect(result.partialPath).toBe(
      '/tmp/unused-spark-results/raw-results-spark__experiment-1__eval-1/eval-1/run-1/result.json.partial'
    );
  });

  it('downloads result metadata separately from agent workspace files', async () => {
    const temporary = mkdtempSync(join(tmpdir(), 'vercel-eval-test-'));
    const sandboxFiles = join(temporary, 'sandbox');
    const workspaceSource = join(sandboxFiles, 'workspace');
    const workspaceArchive = join(sandboxFiles, 'workspace.tgz');
    const resultSource = join(sandboxFiles, 'result.json');
    const output = join(temporary, 'downloaded');
    const pair = {
      eval_id: 'eval-1',
      experiment: 'experiment-1',
      eval_suite: 'benchmark',
    };
    const poisonFilename = 'poison"name';

    try {
      mkdirSync(workspaceSource, { recursive: true });
      writeFileSync(join(workspaceSource, poisonFilename), '');
      writeFileSync(
        resultSource,
        JSON.stringify({
          experiment: pair.experiment,
          eval: pair.eval_id,
          interface: 'cli',
        })
      );
      execFileSync('tar', [
        '-czf',
        workspaceArchive,
        '-C',
        workspaceSource,
        '.',
      ]);

      const pendingResult = await downloadResults(
        {
          downloadFile: async (source, destination) => {
            const fixture = source.path.endsWith('result.json')
              ? resultSource
              : workspaceArchive;
            mkdirSync(dirname(destination.path), { recursive: true });
            copyFileSync(fixture, destination.path);
            return destination.path;
          },
        },
        pair,
        1,
        output
      );

      const runDirectory = join(
        output,
        `raw-results-${pair.eval_suite}__experiment-1__eval-1`,
        pair.eval_id,
        'run-1'
      );
      expect(readdirSync(runDirectory).sort()).toEqual([
        'result.json.partial',
        'session-archive.tar.gz',
        'workspace.tgz',
      ]);
      expect(
        JSON.parse(readFileSync(pendingResult.partialPath, 'utf8'))
      ).toMatchObject({ experiment: pair.experiment, eval: pair.eval_id });

      const sandboxUsage = { memory: 8_192 };
      finalizeResult(pendingResult, sandboxUsage);
      expect(readdirSync(runDirectory).sort()).toEqual([
        'result.json',
        'session-archive.tar.gz',
        'workspace.tgz',
      ]);
      expect(
        JSON.parse(readFileSync(pendingResult.finalPath, 'utf8'))
      ).toMatchObject({ sandboxUsage });

      const extracted = join(temporary, 'extracted');
      mkdirSync(extracted);
      execFileSync('tar', [
        '-xzf',
        join(runDirectory, 'workspace.tgz'),
        '-C',
        extracted,
      ]);
      expect(readFileSync(join(extracted, poisonFilename), 'utf8')).toBe('');
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });

  it('keeps malformed results hidden as partial', () => {
    const temporary = mkdtempSync(join(tmpdir(), 'vercel-eval-test-'));
    const partialPath = join(temporary, 'result.json.partial');
    const finalPath = join(temporary, 'result.json');

    try {
      writeFileSync(partialPath, '{');
      expect(() =>
        finalizeResult({ partialPath, finalPath }, { memory: 8_192 })
      ).toThrow();
      expect(readdirSync(temporary)).toEqual(['result.json.partial']);
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });

  it('returns stopped sandbox usage', async () => {
    const usage = {
      activeCpuDurationMs: 12_345,
      duration: 23_456,
      memory: 8_192,
      networkTransfer: { ingress: 100, egress: 200 },
    };

    await expect(
      cleanupSandbox(
        {
          name: 'sandbox-1',
          stop: async () => ({ status: 'stopped', ...usage }),
          delete: async () => undefined,
        },
        '[experiment-1 x eval-1 run 1]'
      )
    ).resolves.toEqual(usage);
  });

  it('polls stop until the session is stopped', async () => {
    const stop = vi
      .fn()
      .mockResolvedValueOnce({ status: 'stopping', memory: 8_192 })
      .mockResolvedValueOnce({ status: 'stopped', memory: 8_192, duration: 1 });

    await expect(
      cleanupSandbox(
        { name: 'sandbox-1', stop, delete: async () => undefined },
        '[experiment-1 x eval-1 run 1]'
      )
    ).resolves.toMatchObject({ duration: 1 });
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it('does not poll a failed session', async () => {
    const stop = vi.fn().mockResolvedValue({ status: 'failed', memory: 8_192 });

    await cleanupSandbox(
      { name: 'sandbox-1', stop, delete: async () => undefined },
      '[experiment-1 x eval-1 run 1]'
    );
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('accepts stopped usage without optional SDK metrics', async () => {
    await expect(
      cleanupSandbox(
        {
          name: 'sandbox-1',
          stop: async () => ({ status: 'stopped', memory: 8_192 }),
          delete: async () => undefined,
        },
        '[experiment-1 x eval-1 run 1]'
      )
    ).resolves.toEqual({ memory: 8_192 });
  });

  it('returns no usage when the sandbox cannot stop', async () => {
    await expect(
      cleanupSandbox(
        {
          name: 'sandbox-1',
          stop: async () => {
            throw new Error('sandbox timed out');
          },
          delete: async () => undefined,
        },
        '[experiment-1 x eval-1 run 1]'
      )
    ).resolves.toBeUndefined();
  });

  it('stops and deletes every tracked sandbox on shutdown', async () => {
    const make = (name: string) => ({
      name,
      stop: vi.fn(async () => ({ status: 'stopped' as const, memory: 1 })),
      delete: vi.fn(async () => undefined),
    });
    const [a, b] = [make('sandbox-a'), make('sandbox-b')];
    trackSandbox(a);
    trackSandbox(b);

    await stopLiveSandboxes();
    expect(a.stop).toHaveBeenCalledTimes(1);
    expect(b.delete).toHaveBeenCalledTimes(1);

    await stopLiveSandboxes();
    expect(a.stop).toHaveBeenCalledTimes(1);
  });

  it('stops waiting on a hung sandbox after the timeout', async () => {
    const hung = {
      name: 'sandbox-hung',
      stop: () => new Promise<never>(() => undefined),
      delete: async () => undefined,
    };
    trackSandbox(hung);

    await expect(stopLiveSandboxes(10)).resolves.toBeUndefined();
  });

  it('retries sandbox creation only on 429s and 5xx API responses', () => {
    const apiError = (status: number) =>
      new APIError(new Response(null, { status }));
    expect(isRetryableSandboxCreateError(apiError(429), 1)).toBe(true);
    expect(isRetryableSandboxCreateError(apiError(500), 1)).toBe(true);
    expect(isRetryableSandboxCreateError(apiError(401), 1)).toBe(false);
    expect(isRetryableSandboxCreateError(apiError(400), 1)).toBe(false);
  });

  it('retries a real network error through the full attempt budget', () => {
    const networkError = new TypeError('fetch failed', {
      cause: Object.assign(new Error('read ECONNRESET'), {
        code: 'ECONNRESET',
      }),
    });
    expect(isRetryableSandboxCreateError(networkError, 1)).toBe(true);
    expect(isRetryableSandboxCreateError(networkError, 12)).toBe(true);
  });

  it('caps an unrecognized error to a couple of attempts', () => {
    const mystery = new Error('something we have never seen');
    expect(isRetryableSandboxCreateError(mystery, 1)).toBe(true);
    expect(isRetryableSandboxCreateError(mystery, 2)).toBe(true);
    expect(isRetryableSandboxCreateError(mystery, 3)).toBe(false);
  });

  it('marks definitive 4xx API responses as terminal', () => {
    const apiError = (status: number) =>
      new APIError(new Response(null, { status }));

    expect(isTerminalSandboxCreateError(apiError(401))).toBe(true);
    expect(isTerminalSandboxCreateError(apiError(400))).toBe(true);
  });

  it('does not mark retryable or unknown errors as terminal', () => {
    const apiError = (status: number) =>
      new APIError(new Response(null, { status }));
    const networkError = new TypeError('fetch failed', {
      cause: Object.assign(new Error('read ECONNRESET'), {
        code: 'ECONNRESET',
      }),
    });
    const mystery = new Error('something we have never seen');

    expect(isTerminalSandboxCreateError(apiError(429))).toBe(false);
    expect(isTerminalSandboxCreateError(apiError(500))).toBe(false);
    expect(isTerminalSandboxCreateError(networkError)).toBe(false);
    expect(isTerminalSandboxCreateError(mystery)).toBe(false);
  });
});

describe('expandJobs', () => {
  const pair = (evalId: string) => ({
    eval_id: evalId,
    experiment: 'model-a',
    eval_suite: 'benchmark',
  });

  it('gives every pair one job per run', () => {
    const jobs = expandJobs([pair('eval-1'), pair('eval-2')], 3);

    expect(jobs).toHaveLength(6);
    expect(jobs.map((job) => `${job.pair.eval_id}#${job.run}`)).toEqual([
      'eval-1#1',
      'eval-1#2',
      'eval-1#3',
      'eval-2#1',
      'eval-2#2',
      'eval-2#3',
    ]);
  });

  it('numbers runs from one so indexes are stable across sandboxes', () => {
    expect(expandJobs([pair('eval-1')], 3).map((job) => job.run)).toEqual([
      1, 2, 3,
    ]);
  });

  it('reduces to one job per pair for a single run', () => {
    expect(expandJobs([pair('eval-1'), pair('eval-2')], 1)).toHaveLength(2);
  });
});

const MINUTE = 60_000;
const SANDBOX_VCPUS = 4;

/** Most vCPUs the API can admit `ms` after idle, from the starting bucket plus a fully ramped refill. */
function quotaAllowance(ms: number): number {
  const minutes = ms / MINUTE;
  const { startPerMinute, rampPerMinute } = SANDBOX_VCPU_QUOTA;
  return (
    startPerMinute +
    startPerMinute * minutes +
    (rampPerMinute / 2) * minutes ** 2
  );
}

/** Queues `count` sandbox-sized acquires, each synced `responseMs` later without quota headers if given. */
function queueSandboxes(pacer: VcpuPacer, count: number, responseMs?: number) {
  const grants: number[] = [];
  const done = Promise.all(
    Array.from({ length: count }, () =>
      pacer.acquire(SANDBOX_VCPUS).then(async () => {
        grants.push(Date.now());
        if (responseMs === undefined) return;
        await new Promise((resolve) => setTimeout(resolve, responseMs));
        pacer.sync(201);
      })
    )
  );
  return { grants, done };
}

/** A pacer past its cold start, running on the documented starting rate. */
function probedPacer(): VcpuPacer {
  const pacer = new VcpuPacer();
  pacer.sync(200);
  return pacer;
}

/** Time of the next sandbox-sized grant, within a minute. */
async function nextGrantAt(pacer: VcpuPacer): Promise<number> {
  const { grants, done } = queueSandboxes(pacer, 1);
  await vi.advanceTimersByTimeAsync(MINUTE);
  await done;
  return grants[0];
}

describe('VcpuPacer', () => {
  beforeEach(() => vi.useFakeTimers({ now: 0 }));
  afterEach(() => vi.useRealTimers());

  it('paces a full refresh (420 x 4 vCPU) within the quota ramp', async () => {
    const pacer = probedPacer();
    const { grants, done } = queueSandboxes(pacer, 420);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    await done;

    // The first burst leaves 20% of the 150 vCPU starting allowance unspent.
    expect(grants.filter((at) => at === 0)).toHaveLength(30);
    const firstMinute = grants.filter((at) => at <= MINUTE).length;
    expect(firstMinute * SANDBOX_VCPUS).toBeLessThanOrEqual(
      quotaAllowance(MINUTE)
    );
    grants.forEach((at, index) => {
      expect((index + 1) * SANDBOX_VCPUS).toBeLessThanOrEqual(
        quotaAllowance(at)
      );
    });
    // The ramp still finishes the whole wave in a few minutes.
    expect(grants.at(-1)).toBeLessThan(3 * MINUTE);
  });

  it('keeps the ramp while responses without quota headers arrive mid-wait', async () => {
    const pacer = new VcpuPacer();
    const { grants, done } = queueSandboxes(pacer, 420, 1_000);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    await done;
    expect(grants.at(-1)).toBeLessThan(3 * MINUTE);
  });

  it('restarts at the starting rate after the quota hold expires', async () => {
    const pacer = probedPacer();
    const wave = queueSandboxes(pacer, 420);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    await wave.done;

    await vi.advanceTimersByTimeAsync(SANDBOX_VCPU_QUOTA.holdMs);
    const start = Date.now();
    const { grants } = queueSandboxes(pacer, 100);
    await vi.advanceTimersByTimeAsync(0);
    // A cold start again: one create goes first, and its reply opens the rest.
    expect(grants).toHaveLength(1);
    pacer.sync(201, 150, 150 - SANDBOX_VCPUS);
    await vi.advanceTimersByTimeAsync(0);
    expect(grants.filter((at) => at === start)).toHaveLength(30);
  });

  it("recomputes a queued request's reserve after a 429", async () => {
    const pacer = probedPacer();
    const wave = queueSandboxes(pacer, 420);
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    const granted = wave.grants.length;
    pacer.sync(429, 150, 0);
    const drainedAt = Date.now();

    // At 150/min the head of the queue needs 4 + 30 vCPUs, about 13.6s.
    await vi.advanceTimersByTimeAsync(15_000);
    expect(wave.grants.length).toBeGreaterThan(granted);
    expect(wave.grants[granted] - drainedAt).toBeGreaterThan(12_000);
  });

  it('keeps granting after the wall clock steps back', async () => {
    const pacer = probedPacer();
    const { grants, done } = queueSandboxes(pacer, 60);
    await vi.advanceTimersByTimeAsync(5_000);
    vi.setSystemTime(Date.now() - MINUTE);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    await done;
    expect(grants).toHaveLength(60);
  });

  it.each([
    // A 429 without usable headers still drains it: 4 + 30 vCPUs at 150/min.
    { status: 429, limit: undefined, remaining: undefined, waitMs: 13_600 },
    { status: 429, limit: 0.5, remaining: undefined, waitMs: 13_600 },
    // Above the vCPU quota's range, so another quota's headers.
    { status: 429, limit: 10_000, remaining: 9_000, waitMs: 13_600 },
    // The reported rate replaces the estimate: 4 + 12 vCPUs at 60/min.
    { status: 429, limit: 60, remaining: 0, waitMs: 16_000 },
    // Including on a successful create once the API has ramped: 4 + 1,000 vCPUs at 5,000/min.
    { status: 201, limit: 5_000, remaining: 0, waitMs: 12_048 },
    // Other projects' spend shows up on successful creates too.
    { status: 201, limit: 150, remaining: 0, waitMs: 13_600 },
    { status: 201, limit: 150, remaining: -34, waitMs: 27_200 },
  ])(
    'resyncs from a $status reporting $limit vCPUs/min with $remaining left',
    async ({ status, limit, remaining, waitMs }) => {
      const pacer = new VcpuPacer();
      await pacer.acquire(SANDBOX_VCPUS);
      pacer.sync(status, limit, remaining);
      const grantedAt = await nextGrantAt(pacer);
      expect(grantedAt).toBeGreaterThanOrEqual(waitMs);
      expect(grantedAt).toBeLessThanOrEqual(waitMs + 2);
    }
  );

  it('never raises the allowance from a stale remaining', async () => {
    const pacer = new VcpuPacer();
    pacer.sync(429);
    pacer.sync(201, 150, 1_000);
    // Still waits for 4 + 30 vCPUs at 150/min after the drain.
    expect(await nextGrantAt(pacer)).toBeGreaterThanOrEqual(13_600);
  });

  it.each([
    // The first burst leaves 20% of the starting allowance unspent.
    { limit: 150, sandboxes: 30 },
    { limit: 500, sandboxes: 100 },
    { limit: 1_000, sandboxes: 200 },
  ])(
    'sends one create first, then opens the bucket of a $limit vCPUs/min start',
    async ({ limit, sandboxes }) => {
      const pacer = new VcpuPacer();
      const { grants } = queueSandboxes(pacer, 420);
      await vi.advanceTimersByTimeAsync(5_000);
      // Everything else waits on the first create's reply.
      expect(grants).toHaveLength(1);

      pacer.sync(201, limit, limit - SANDBOX_VCPUS);
      await vi.advanceTimersByTimeAsync(0);
      expect(grants).toHaveLength(sandboxes);
    }
  );

  it("starts from what's left when another project has spent the quota", async () => {
    const pacer = new VcpuPacer();
    const { grants } = queueSandboxes(pacer, 420);
    await vi.advanceTimersByTimeAsync(0);
    // A 500 vCPUs/min start with 116 vCPUs already spent elsewhere, plus our 4.
    pacer.sync(201, 500, 380);
    await vi.advanceTimersByTimeAsync(0);

    // The next 70 creates (280 vCPUs) all fit in the 380 left, keeping the reserve.
    expect(grants).toHaveLength(71);
  });

  it('raises the allowance only from the first reply of a cold start', async () => {
    const pacer = new VcpuPacer();
    await pacer.acquire(SANDBOX_VCPUS);
    pacer.sync(201, 150, 0);
    // The rate follows a later, higher limit, but the allowance stays drained.
    pacer.sync(201, 500, 400);
    // Waits for 4 + 100 vCPUs at 500/min.
    const grantedAt = await nextGrantAt(pacer);
    expect(grantedAt).toBeGreaterThanOrEqual(12_480);
    expect(grantedAt).toBeLessThanOrEqual(12_482);
  });

  it.each([
    {
      name: 'a first reply without quota headers',
      settle: (pacer: VcpuPacer) => pacer.sync(503),
    },
    {
      name: 'a first create that failed without a reply',
      settle: (pacer: VcpuPacer) => pacer.abandon(),
    },
  ])('falls back to the documented start after $name', async ({ settle }) => {
    const pacer = new VcpuPacer();
    const { grants } = queueSandboxes(pacer, 420);
    await vi.advanceTimersByTimeAsync(0);
    expect(grants).toHaveLength(1);

    settle(pacer);
    await vi.advanceTimersByTimeAsync(0);
    expect(grants).toHaveLength(30);
  });

  it('stops waiting on a first create that is never answered', async () => {
    const pacer = new VcpuPacer();
    const { grants } = queueSandboxes(pacer, 420);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(grants).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    // The starting bucket has refilled by then, so a full first burst follows.
    expect(grants).toHaveLength(31);
  });

  it('sends one create first again after the quota hold expires', async () => {
    const pacer = new VcpuPacer();
    await pacer.acquire(SANDBOX_VCPUS);
    pacer.sync(201, 500, 496);
    await vi.advanceTimersByTimeAsync(SANDBOX_VCPU_QUOTA.holdMs);

    const { grants } = queueSandboxes(pacer, 420);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(grants).toHaveLength(1);
    pacer.sync(201, 500, 496);
    await vi.advanceTimersByTimeAsync(0);
    expect(grants).toHaveLength(100);
  });
});

describe('VcpuQuotaStats', () => {
  beforeEach(() => vi.useFakeTimers({ now: 0 }));
  afterEach(() => vi.useRealTimers());

  const created = { status: 201, vcpus: SANDBOX_VCPUS, pacerWaitMs: 0 };

  it('reports the busiest 60s window as the peak allocation rate', () => {
    const stats = new VcpuQuotaStats();
    // 10 sandboxes at 0s, 20 at 30s, 5 at 60s: the first batch has left the window by then.
    for (const [at, count] of [
      [0, 10],
      [30_000, 20],
      [MINUTE, 5],
    ]) {
      vi.setSystemTime(at);
      for (let index = 0; index < count; index += 1) stats.record(created);
    }

    expect(stats.snapshot()).toMatchObject({
      requests: 35,
      created: 35,
      allocatedVcpus: 140,
      peakVcpusPerMinute: 120,
      allocationSpanMs: MINUTE,
    });
  });

  it('counts 429s without allocating their vCPUs', () => {
    const stats = new VcpuQuotaStats();
    stats.record({ ...created, status: 429 });
    stats.record({ ...created, status: 500 });
    stats.record(created);

    expect(stats.snapshot()).toMatchObject({
      requests: 3,
      created: 1,
      rateLimited: 1,
      allocatedVcpus: 4,
    });
  });

  it('counts a create that got no response as a request only', () => {
    const stats = new VcpuQuotaStats();
    stats.record({ status: 0, vcpus: 4, pacerWaitMs: 2_000 });

    const snapshot = stats.snapshot();
    expect(snapshot).toMatchObject({
      requests: 1,
      created: 0,
      rateLimited: 0,
      allocatedVcpus: 0,
      longestPacerWaitMs: 2_000,
    });
    expect(Object.fromEntries(vcpuQuotaReport(snapshot))).toMatchObject({
      'Sandboxes created': '0',
      'Creates rate limited (429)': '0 of 1',
    });
  });

  it('keeps the starting and highest quota limit, ignoring other quotas', () => {
    const stats = new VcpuQuotaStats();
    // 10,000 is the control-plane request limit, not the vCPU quota.
    for (const limit of [10_000, 150, 650, undefined, 400]) {
      stats.record({ ...created, limit });
    }

    expect(stats.snapshot()).toMatchObject({
      firstLimit: 150,
      highestLimit: 650,
    });
  });

  it('averages pacer waits over every create request', () => {
    const stats = new VcpuQuotaStats();
    stats.record({ ...created, pacerWaitMs: 0 });
    stats.record({ ...created, status: 429, pacerWaitMs: 3_000 });
    stats.record({ ...created, pacerWaitMs: 9_000 });

    expect(stats.snapshot()).toMatchObject({
      averagePacerWaitMs: 4_000,
      longestPacerWaitMs: 9_000,
    });
  });

  it('reports an empty run without limits', () => {
    const snapshot = new VcpuQuotaStats().snapshot();
    expect(snapshot).toMatchObject({ requests: 0, peakVcpusPerMinute: 0 });
    expect(isRateLimitedTooOften(snapshot)).toBe(false);
    expect(Object.fromEntries(vcpuQuotaReport(snapshot))).toMatchObject({
      'Quota limit at start': 'not reported',
      'Creates rate limited (429)': '0 of 0',
    });
  });

  it('flags a run only when more than 10% of creates are rate limited', () => {
    const stats = new VcpuQuotaStats();
    for (let index = 0; index < 9; index += 1) stats.record(created);
    stats.record({ ...created, status: 429 });
    expect(isRateLimitedTooOften(stats.snapshot())).toBe(false);

    stats.record({ ...created, status: 429 });
    const snapshot = stats.snapshot();
    expect(isRateLimitedTooOften(snapshot)).toBe(true);
    expect(Object.fromEntries(vcpuQuotaReport(snapshot))).toMatchObject({
      'Sandboxes created': '9',
      'vCPUs allocated': '36',
      'Peak allocation rate': '36 vCPUs/min',
      'Creates rate limited (429)': '2 of 11',
    });
  });
});

describe('shutdown handling', () => {
  const makeSandbox = (name: string) => ({
    name,
    stop: vi.fn(async () => ({ status: 'stopped' as const, memory: 1 })),
    delete: vi.fn(async () => undefined),
  });
  let remove: (() => void) | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    remove?.();
    remove = undefined;
    resetShutdownStateForTests();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps its listener attached and survives a doubled SIGINT', async () => {
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    const sandbox = makeSandbox('sandbox-a');
    trackSandbox(sandbox);
    remove = installShutdownHandlers();
    const before = process.listenerCount('SIGINT');

    process.emit('SIGINT');
    process.emit('SIGINT');
    await vi.runAllTimersAsync();

    expect(process.listenerCount('SIGINT')).toBe(before);
    expect(sandbox.stop).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(130);
  });

  it('force-exits on a later repeat signal while cleanup hangs', async () => {
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    trackSandbox({
      name: 'hung',
      stop: () => new Promise<never>(() => undefined),
      delete: async () => undefined,
    });
    remove = installShutdownHandlers();

    process.emit('SIGTERM');
    await vi.advanceTimersByTimeAsync(500);
    process.emit('SIGTERM');
    expect(exit).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2_000);
    process.emit('SIGTERM');
    expect(exit).toHaveBeenCalledWith(143);
  });

  it('stops a create that resolves after shutdown began instead of using it', async () => {
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    remove = installShutdownHandlers();
    const late = makeSandbox('late');
    let finish!: (sandbox: typeof late) => void;
    const creating = createTrackedSandbox(
      () => new Promise<typeof late>((resolve) => (finish = resolve))
    );
    const outcome = expect(creating).rejects.toThrow(/shutdown began/);

    process.emit('SIGINT');
    const waited = vi.fn();
    void stopLiveSandboxes().then(waited);
    await vi.advanceTimersByTimeAsync(0);
    expect(waited).not.toHaveBeenCalled();

    finish(late);
    await outcome;
    await vi.advanceTimersByTimeAsync(0);

    expect(late.stop).toHaveBeenCalledTimes(1);
    expect(late.delete).toHaveBeenCalledTimes(1);
    expect(waited).toHaveBeenCalled();
  });

  it('tracks a create that resolves before shutdown', async () => {
    const sandbox = makeSandbox('early');
    await expect(createTrackedSandbox(async () => sandbox)).resolves.toBe(
      sandbox
    );

    await stopLiveSandboxes();

    expect(sandbox.stop).toHaveBeenCalledTimes(1);
  });

  it('bounds the wait for a create that never resolves', async () => {
    void createTrackedSandbox(() => new Promise<never>(() => undefined));

    const done = vi.fn();
    void stopLiveSandboxes(100).then(done);
    await vi.advanceTimersByTimeAsync(100);

    expect(done).toHaveBeenCalled();
  });

  it('refuses new creates once shutdown has begun', async () => {
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    remove = installShutdownHandlers();
    process.emit('SIGINT');
    await vi.advanceTimersByTimeAsync(0);

    await expect(
      createTrackedSandbox(async () => makeSandbox('x'))
    ).rejects.toThrow(/shutdown in progress/);
  });
});
