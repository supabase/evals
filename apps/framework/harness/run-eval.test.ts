import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EvalManifest, ExperimentConfig } from './types.js';
import { runOne, serializeResult } from './run-eval.js';

const mocks = vi.hoisted(() => ({
  bootStagingBackend: vi.fn(),
  bootPlatformBackend: vi.fn(),
}));

vi.mock('@supabase-evals/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@supabase-evals/core')>()),
  bootStagingBackend: mocks.bootStagingBackend,
}));

vi.mock('./platform-backend.js', () => ({
  ACCESS_TOKEN: 'sbp_' + '0'.repeat(40),
  bootPlatformBackend: mocks.bootPlatformBackend,
}));

describe('smoke selection', () => {
  it('plans eligible experiments in every suite and honors filters', () => {
    const plan = (...args: string[]) =>
      execFileSync(
        process.execPath,
        [
          '--import',
          'tsx/esm',
          'harness/run-eval.ts',
          '--smoke',
          '--dry',
          ...args,
        ],
        { cwd: import.meta.dirname + '/..', encoding: 'utf8' }
      );
    const all = plan();
    for (const suite of ['benchmark', 'regression', 'docs', 'cli']) {
      expect(all).toContain(`PLAN ${suite}/`);
    }
    expect(all).toContain('PLAN cli/codex-gpt-6-luna-cli-absent x');
    expect(all).toContain('PLAN cli/codex-gpt-6-luna-cli-nodaemon x');

    const filtered = plan(
      '--suite',
      'regression',
      '--eval',
      'resolve-dataapi-002-secure-default-grants'
    );
    expect(filtered).toContain('PLAN regression/');
    expect(filtered).toContain(' x resolve-dataapi-002-secure-default-grants ');
    expect(filtered).not.toContain('PLAN benchmark/');
  }, 15000);
});

describe('experiment selection', () => {
  it('infers the suite, pairs each suite, and rejects missing names', () => {
    const plan = (...args: string[]) =>
      execFileSync(
        process.execPath,
        ['--import', 'tsx/esm', 'harness/run-eval.ts', '--dry', ...args],
        {
          cwd: import.meta.dirname + '/..',
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );
    const single = plan(
      '--eval',
      'resolve-dataapi-001-empty-results',
      '--experiment',
      'codex-gpt-6-luna'
    );
    expect(single).toContain(
      'PLAN benchmark/codex-gpt-6-luna x resolve-dataapi-001-empty-results'
    );
    expect(single).not.toContain('PLAN regression/');

    const both = plan(
      '--suite',
      'benchmark,regression',
      '--experiment',
      'codex-gpt-6-luna'
    );
    expect(both).toContain('PLAN benchmark/codex-gpt-6-luna x');
    expect(both).toContain('PLAN regression/codex-gpt-6-luna x');
    expect(() =>
      plan('--suite', 'benchmark,regression', '--experiment', 'grok-4.7')
    ).toThrow('regression/grok-4.7');
  }, 15000);
});

describe('runOne hosted project dispatch', () => {
  const STOP = 'stop-before-agent-run';
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'run-eval-hosted-'));
    writeFileSync(
      join(dir, 'PROMPT.md'),
      '---\nstage: resolve\ninterface: cli\npreinstallCli: true\nstartLocalStack: false\nproduct: [database]\ntopic: [migrations]\n---\nDo it.'
    );
    writeFileSync(join(dir, 'EVAL.mjs'), 'export default async () => ({});');
    mocks.bootStagingBackend.mockReset();
    mocks.bootPlatformBackend.mockReset();
    vi.stubEnv('SUPABASE_EVALS_STAGING_ACCESS_TOKEN', 'sbp_staging_token');
    vi.stubEnv('SUPABASE_EVALS_STAGING_ORG_ID', 'org_123');
    vi.stubEnv('SUPABASE_EVALS_STAGING_REGION', '');
    vi.stubEnv('GITHUB_RUN_ID', '987');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  function manifest(
    hostedProject: boolean | 'staging' | undefined,
    mode: EvalManifest['mode'] = 'local-stack'
  ): EvalManifest {
    return {
      id: 'hosted-eval',
      mode,
      metadata: { product: [], interface: 'cli', hostedProject },
      stage: 'resolve',
      product: [],
      suite: 'cli',
      topic: [],
      dir,
      promptPath: join(dir, 'PROMPT.md'),
      evalPath: join(dir, 'EVAL.mjs'),
      remoteDir: join(dir, 'remote'),
    } as unknown as EvalManifest;
  }

  function experiment() {
    const startSession = vi.fn(async () => {
      throw new Error(STOP);
    });
    const exp = {
      agent: { id: 'claude-code', runsInSandbox: true },
      skills: [],
      localStack: { startSession },
    } as unknown as ExperimentConfig;
    return { exp, startSession };
  }

  function platformLiteBackend() {
    const close = vi.fn(async () => undefined);
    mocks.bootPlatformBackend.mockResolvedValue({
      url: 'http://127.0.0.1:5555',
      pgPort: 5556,
      ref: 'evalshostedprojectxy',
      accessToken: 'sbp_' + '0'.repeat(40),
      mgmt: {},
      query: vi.fn(),
      invokeFunction: vi.fn(),
      close,
    });
    return close;
  }

  function stagingBackend() {
    const close = vi.fn(async () => undefined);
    mocks.bootStagingBackend.mockResolvedValue({
      ref: 'stagingrefabcdefghij',
      accessToken: 'sbp_staging_token',
      dbPassword: 'db-pass',
      mgmt: {},
      query: vi.fn(),
      invokeFunction: vi.fn(),
      close,
    });
    return close;
  }

  it('boots platform-lite, not staging, for hostedProject: true', async () => {
    const close = platformLiteBackend();
    const { exp, startSession } = experiment();
    await expect(runOne('exp', exp, manifest(true), 0)).rejects.toThrow(STOP);
    expect(mocks.bootPlatformBackend).toHaveBeenCalledOnce();
    expect(mocks.bootStagingBackend).not.toHaveBeenCalled();
    expect(startSession).toHaveBeenCalledWith(
      expect.objectContaining({
        hosted: expect.objectContaining({
          kind: 'platform-lite',
          port: 5555,
          pgPort: 5556,
          ref: 'evalshostedprojectxy',
        }),
      })
    );
    expect(close).toHaveBeenCalledOnce();
  });

  it('boots staging, not platform-lite, for hostedProject: staging and passes the link through', async () => {
    const close = stagingBackend();
    const { exp, startSession } = experiment();
    await expect(runOne('exp', exp, manifest('staging'), 0)).rejects.toThrow(
      STOP
    );
    expect(mocks.bootPlatformBackend).not.toHaveBeenCalled();
    expect(mocks.bootStagingBackend).toHaveBeenCalledWith(
      expect.objectContaining({
        accessToken: 'sbp_staging_token',
        orgId: 'org_123',
        region: undefined,
        runId: '987',
      })
    );
    expect(startSession).toHaveBeenCalledWith(
      expect.objectContaining({
        hosted: expect.objectContaining({
          kind: 'staging',
          ref: 'stagingrefabcdefghij',
          dbPassword: 'db-pass',
        }),
      })
    );
    expect(close).toHaveBeenCalledOnce();
  });

  it('scrubs the staging token and database password from serialized results', async () => {
    stagingBackend();
    const { exp } = experiment();
    await expect(runOne('exp', exp, manifest('staging'), 0)).rejects.toThrow(
      STOP
    );

    const text = serializeResult({
      transcript: [
        { output: 'SUPABASE_ACCESS_TOKEN=sbp_staging_token' },
        { output: 'postgres://postgres:db-pass@host/postgres' },
      ],
      passed: true,
    });

    expect(text).not.toContain('sbp_staging_token');
    expect(text).not.toContain('db-pass');
    expect(JSON.parse(text).transcript[0].output).toBe(
      'SUPABASE_ACCESS_TOKEN=[REDACTED]'
    );
    expect(JSON.parse(text).passed).toBe(true);
  });

  it.each([undefined, false] as const)(
    'boots no hosted backend for hostedProject: %s',
    async (hostedProject) => {
      const { exp, startSession } = experiment();
      await expect(
        runOne('exp', exp, manifest(hostedProject), 0)
      ).rejects.toThrow(STOP);
      expect(mocks.bootPlatformBackend).not.toHaveBeenCalled();
      expect(mocks.bootStagingBackend).not.toHaveBeenCalled();
      expect(startSession).toHaveBeenCalledWith(
        expect.objectContaining({ hosted: undefined })
      );
    }
  );

  it.each([
    ['SUPABASE_EVALS_STAGING_ACCESS_TOKEN'],
    ['SUPABASE_EVALS_STAGING_ORG_ID'],
  ])(
    'errors clearly without booting when %s is unset for a staging eval',
    async (name) => {
      vi.stubEnv(name, '');
      const { exp, startSession } = experiment();
      await expect(runOne('exp', exp, manifest('staging'), 0)).rejects.toThrow(
        'eval hosted-eval sets hostedProject: staging but SUPABASE_EVALS_STAGING_ACCESS_TOKEN and SUPABASE_EVALS_STAGING_ORG_ID are not both set'
      );
      expect(mocks.bootStagingBackend).not.toHaveBeenCalled();
      expect(startSession).not.toHaveBeenCalled();
    }
  );

  it('rejects staging for a tools-mode eval without booting anything', async () => {
    const { exp } = experiment();
    await expect(
      runOne('exp', exp, manifest('staging', 'tools'), 0)
    ).rejects.toThrow(
      'eval hosted-eval: staging is only supported for interface: cli / local-stack evals'
    );
    expect(mocks.bootStagingBackend).not.toHaveBeenCalled();
    expect(mocks.bootPlatformBackend).not.toHaveBeenCalled();
  });
});

describe('eval list with staging evals', () => {
  const stagingEval = 'resolve-database-004-reconcile-migration-history';

  function list(env: Record<string, string>) {
    return JSON.parse(
      execFileSync(
        process.execPath,
        [
          '--import',
          'tsx/esm',
          'harness/run-eval.ts',
          'list',
          '--eval',
          stagingEval,
        ],
        {
          cwd: import.meta.dirname + '/..',
          encoding: 'utf8',
          env: {
            ...process.env,
            SUPABASE_EVALS_STAGING_ACCESS_TOKEN: '',
            SUPABASE_EVALS_STAGING_ORG_ID: '',
            ...env,
          },
        }
      )
    ) as string[];
  }

  it('includes CLI experiments for a staging eval when staging is configured', () => {
    const experiments = list({
      SUPABASE_EVALS_STAGING_ACCESS_TOKEN: 'sbp_staging_token',
      SUPABASE_EVALS_STAGING_ORG_ID: 'org_123',
    });
    expect(experiments).toContain('cli/claude-code-opus-5.5-cli-stable');
    expect(experiments).toContain('cli/codex-gpt-6-luna-cli-absent');
  }, 30000);

  it('skips every CLI experiment for a staging eval when staging is unconfigured', () => {
    expect(list({})).toEqual([]);
  }, 30000);
});
