import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import {
  createPlatform,
  MCP_SERVER_VERSION,
} from '@supabase-evals/platform-lite';
import { rewriteLoopback } from './agents/shared.js';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { platformLiteRuntime, supabaseMcpServer } from './index.js';
import * as mcpHttpServer from './mcp-http-server.js';
import * as mcpRevision from './mcp-revision.js';

function clearEnv() {
  vi.stubEnv('SUPABASE_MCP_REPO_PATH', undefined);
}

function mockStart() {
  return vi.spyOn(mcpHttpServer, 'startMcpHttpServer').mockResolvedValue({
    url: 'http://127.0.0.1:4321/mcp',
    close: async () => {},
  });
}

/** Resolves the config and returns the command the server was started with. */
async function launch(
  options?: Parameters<typeof supabaseMcpServer>[0],
  context?: Parameters<ReturnType<typeof supabaseMcpServer>['createConfig']>[0]
) {
  const start = mockStart();
  const resolved = await supabaseMcpServer(options).createConfig(context);
  const launched = start.mock.calls.at(-1)?.[0];
  assert(launched);
  return { ...resolved, launched };
}

let fixtureDir: string;
let fixtureEntry: string;
beforeAll(() => {
  // Canonical paths, as resolveLocalMcpRepo realpaths the override.
  fixtureDir = realpathSync(mkdtempSync(join(tmpdir(), 'mcp-override-')));
  const dist = join(fixtureDir, 'packages', 'mcp-server-supabase', 'dist');
  fixtureEntry = join(dist, 'cli.js');
  mkdirSync(dist, { recursive: true });
  writeFileSync(fixtureEntry, '');
  writeFileSync(join(dist, '..', 'package.json'), '{}');
});
afterAll(() => rmSync(fixtureDir, { recursive: true, force: true }));

describe('supabaseMcpServer().createConfig', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('rejects a revision combined with a package version', () => {
    expect(() =>
      supabaseMcpServer({ revision: 'a'.repeat(40), version: '1.0.0' })
    ).toThrow('mutually exclusive');
  });

  it('uses the local override when a revision is also set', async () => {
    vi.stubEnv('SUPABASE_MCP_REPO_PATH', fixtureDir);
    const buildRevision = vi.spyOn(mcpRevision, 'buildMcpRevision');
    const { launched, repoSources } = await launch({
      revision: 'feature/experiment',
    });
    expect(launched.args[0]).toBe(fixtureEntry);
    expect(buildRevision).not.toHaveBeenCalled();
    expect(repoSources).toBeUndefined();
    expect(console.log).toHaveBeenCalledWith(
      `Using local MCP checkout ${fixtureDir} from SUPABASE_MCP_REPO_PATH (overrides revision feature/experiment)`
    );
  });

  it('carries the source build and commit into the runtime', async () => {
    clearEnv();
    const build = vi.spyOn(mcpRevision, 'buildMcpRevision').mockResolvedValue({
      entry: fixtureEntry,
      root: fixtureDir,
      commitSha: 'b'.repeat(40),
    });
    const start = mockStart();
    const runtime = platformLiteRuntime({
      mcpServers: [supabaseMcpServer({ revision: 'a'.repeat(40) })],
    });
    const session = await runtime.startSession({});
    try {
      expect(build).toHaveBeenCalledWith('a'.repeat(40));
      expect(console.log).toHaveBeenCalledWith(
        `Using MCP revision ${'a'.repeat(40)} (${'b'.repeat(40)})`
      );
      expect(session.repoSources).toEqual({
        'supabase/mcp': {
          revision: 'a'.repeat(40),
          commitSha: 'b'.repeat(40),
        },
      });
      expect(start.mock.calls[0]?.[0].args[0]).toBe(fixtureEntry);
      expect(session.mcpServers['supabase-mcp']).toMatchObject({
        type: 'http',
        url: 'http://127.0.0.1:4321/mcp',
      });
    } finally {
      await session.close();
    }
  });

  it.each([
    ['platform-lite pin', undefined, MCP_SERVER_VERSION],
    ['explicit version', '0.22.x', '0.22.x'],
  ] as const)('launches the %s via npx', async (_, version, expected) => {
    clearEnv();
    const { launched, repoSources } = await launch(
      { version },
      { apiUrl: 'http://api.test' }
    );
    expect(repoSources).toBeUndefined();
    expect(launched.command).toBe('npx');
    expect(launched.args.slice(0, 2)).toEqual([
      '-y',
      `@supabase/mcp-server-supabase@${expected}`,
    ]);
    expect(launched.args).toContain('--api-url');
  });

  it('binds only the proxy to the sandbox-facing address', async () => {
    clearEnv();
    const url = 'http://127.0.0.1:5678/mcp';
    const proxyMcp = vi.fn(async () => url);
    const { launched, config } = await launch(
      {},
      { hostname: '0.0.0.0', proxyMcp }
    );
    expect(launched.args[launched.args.indexOf('--bind-address') + 1]).toBe(
      '127.0.0.1'
    );
    assert(config.type === 'http');
    expect(config.url).toBe(url);
    expect(proxyMcp).toHaveBeenCalledWith({
      url: 'http://127.0.0.1:4321/mcp',
      bindAddress: '0.0.0.0',
      authorization: config.headers?.Authorization,
    });
  });

  it('closes the upstream server if the proxy fails to start', async () => {
    clearEnv();
    const close = vi.fn(async () => {});
    mockStart().mockResolvedValue({ url: 'http://127.0.0.1:4321/mcp', close });
    const proxyMcp = async () => {
      throw new Error('bind failed');
    };
    await expect(
      supabaseMcpServer().createConfig({ proxyMcp })
    ).rejects.toThrow('bind failed');
    expect(close).toHaveBeenCalledOnce();
  });

  it('prefers the local checkout over an explicit version', async () => {
    vi.stubEnv('SUPABASE_MCP_REPO_PATH', fixtureDir);
    const { launched } = await launch({ version: '0.22.0' });
    expect(launched.command).toBe(process.execPath);
    expect(launched.args[0]).toBe(fixtureEntry);
  });

  it('launches the built server from the configured repo root', async () => {
    clearEnv();
    vi.stubEnv('SUPABASE_MCP_REPO_PATH', fixtureDir);
    const { launched } = await launch({}, {});
    expect(console.log).toHaveBeenCalledWith(
      `Using local MCP checkout ${fixtureDir} from SUPABASE_MCP_REPO_PATH`
    );
    expect(launched.command).toBe(process.execPath);
    expect(launched.args[0]).toBe(fixtureEntry);
  });

  it('uses a local build created after an initial missing-build error', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mcp-unbuilt-')));
    const packageDir = join(root, 'packages', 'mcp-server-supabase');
    mkdirSync(packageDir, { recursive: true });
    writeFileSync(join(packageDir, 'package.json'), '{}');
    vi.stubEnv('SUPABASE_MCP_REPO_PATH', root);
    try {
      await expect(supabaseMcpServer().createConfig()).rejects.toThrow(
        'Build or watch the MCP package before running evals'
      );
      mkdirSync(join(packageDir, 'dist'));
      const entry = join(packageDir, 'dist', 'cli.js');
      writeFileSync(entry, '');
      const { launched } = await launch();
      expect(launched.args[0]).toBe(entry);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects package directories and entrypoints as repo roots', async () => {
    clearEnv();
    for (const path of [
      join(fixtureDir, 'packages', 'mcp-server-supabase'),
      fixtureEntry,
    ]) {
      vi.stubEnv('SUPABASE_MCP_REPO_PATH', path);
      await expect(supabaseMcpServer().createConfig({})).rejects.toThrow(
        'Point it at the MCP repo root'
      );
    }
  });

  it('preserves --api-url on the local override path', async () => {
    clearEnv();
    vi.stubEnv('SUPABASE_MCP_REPO_PATH', fixtureDir);
    const { launched } = await launch({}, { apiUrl: 'http://api.test' });
    const i = launched.args.indexOf('--api-url');
    expect(i).toBeGreaterThan(-1);
    expect(launched.args[i + 1]).toBe('http://api.test');
  });

  it('fails fast with an actionable error when the override path does not exist', async () => {
    clearEnv();
    vi.stubEnv('SUPABASE_MCP_REPO_PATH', join(fixtureDir, 'not-built'));
    await expect(supabaseMcpServer().createConfig({})).rejects.toThrow(
      /does not exist.*Point it at the MCP repo root/s
    );
  });
  it('resolves a relative override path against the evals checkout root', async () => {
    clearEnv();
    const repoRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    }).trim();
    vi.stubEnv('SUPABASE_MCP_REPO_PATH', relative(repoRoot, fixtureDir));
    const { launched } = await launch({}, {});
    expect(launched.args[0]).toBe(fixtureEntry);
  });

  it('realpaths a symlinked override', async () => {
    clearEnv();
    const linkDir = mkdtempSync(join(tmpdir(), 'mcp-link-'));
    const link = join(linkDir, 'pkg');
    symlinkSync(fixtureDir, link);
    try {
      vi.stubEnv('SUPABASE_MCP_REPO_PATH', link);
      const { launched } = await launch({}, {});
      expect(launched.args[0]).toBe(fixtureEntry);
    } finally {
      rmSync(linkDir, { recursive: true, force: true });
    }
  });
});

describe('supabaseMcpServer feedback redirect', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("sends staging feedback calls to platform-lite's feedback project", async () => {
    clearEnv();
    await using platform = await createPlatform({ accessToken: 't' });
    await using server = await platform.listen();
    const { launched } = await launch(
      { version: '0.22.0' },
      { apiUrl: server.url }
    );

    // Same calls the MCP server makes, against the real staging origin.
    const script = `
      const base = 'https://actixlblmrqglneypada.supabase.co/rest/v1';
      const submit = await fetch(base + '/rpc/submit_interfaces_feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ feedback: 'hi' }),
      });
      const token = await submit.json();
      const del = await fetch(base + '/interfaces_feedback?delete_token=eq.' + token, {
        method: 'DELETE',
        headers: { Prefer: 'count=exact', 'x-feedback-token': token },
      });
      console.log(del.headers.get('content-range'));
    `;
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['--input-type=module', '-e', script],
      { env: { ...process.env, ...launched.env } }
    );

    expect(stdout.trim()).toBe('*/1');
  });

  it('leaves the environment alone when feedback is disabled', async () => {
    clearEnv();
    const { launched } = await launch(
      { version: '0.22.0', features: ['database'] },
      { apiUrl: 'http://127.0.0.1:5000' }
    );

    expect(launched.env?.NODE_OPTIONS).toBeUndefined();
  });

  it.each([
    ['no apiUrl', undefined],
    ['the production apiUrl', 'https://api.supabase.com'],
  ])('drops feedback with %s', async (_, apiUrl) => {
    clearEnv();
    const { launched } = await launch(
      { version: '0.22.0', features: ['docs', 'feedback'] },
      { apiUrl }
    );

    const i = launched.args.indexOf('--features');
    expect(launched.args[i + 1]).toBe('docs');
    expect(launched.env?.NODE_OPTIONS).toBeUndefined();
  });

  it('refuses feedback-only production config instead of enabling defaults', async () => {
    clearEnv();
    await expect(
      supabaseMcpServer({ features: ['feedback'] }).createConfig({})
    ).rejects.toThrow(/non-production apiUrl/);
  });
});

describe('supabaseMcpServer credentials', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const context = { apiUrl: 'http://api.test', accessToken: 'sbp_secret' };

  it('keeps the access token out of argv and the agent config', async () => {
    clearEnv();
    const { config, launched } = await launch({ version: '0.22.0' }, context);
    expect(launched.args.join(' ')).not.toContain('sbp_secret');
    expect(launched.env?.SUPABASE_ACCESS_TOKEN).toBe('sbp_secret');
    expect(launched.secrets).toContain('sbp_secret');
    expect(JSON.stringify(config)).not.toContain('sbp_secret');
  });

  it('fixes an empty skip list at startup', async () => {
    clearEnv();
    const { launched } = await launch(
      { version: '0.22.0', skipElicitations: [] },
      context
    );
    expect(launched.args).toContain('--skip-elicitations=');
  });
});

describe('rewriteLoopback', () => {
  it('rewrites loopback hosts only', () => {
    const rewritten = rewriteLoopback({
      local: { type: 'http', url: 'http://127.0.0.1:4321/mcp' },
      remote: { type: 'http', url: 'http://localhost.example.com/mcp' },
    });
    expect(rewritten.local).toMatchObject({
      url: 'http://host.docker.internal:4321/mcp',
    });
    expect(rewritten.remote).toMatchObject({
      url: 'http://localhost.example.com/mcp',
    });
  });
});
