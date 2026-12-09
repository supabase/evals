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
import {
  type McpServerConfig,
  platformLiteRuntime,
  supabaseMcpServer,
  supabaseMcpServerMounts,
} from './index.js';
import * as mcpHttpServer from './mcp-http-server.js';
import * as mcpRevision from './mcp-revision.js';

function clearEnv() {
  vi.stubEnv('SUPABASE_MCP_REPO_PATH', undefined);
}

function asStdio(config: McpServerConfig | undefined) {
  assert(config && config.type !== 'http');
  return config;
}

let fixtureDir: string;
let fixtureEntry: string;
beforeAll(() => {
  // Use canonical paths to match Docker's bind-mount view on macOS.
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
    const { config, repoSources } = await supabaseMcpServer({
      revision: 'feature/experiment',
    }).createConfig();
    expect(asStdio(config).args?.[0]).toBe(fixtureEntry);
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
      mountRoot: fixtureDir,
      commitSha: 'b'.repeat(40),
    });
    const runtime = platformLiteRuntime({
      mcpServers: [supabaseMcpServer({ revision: 'a'.repeat(40) })],
    });
    const session = await runtime.startSession({});
    try {
      expect(build).toHaveBeenCalledWith('a'.repeat(40));
      expect(console.log).toHaveBeenCalledWith(
        `Using MCP revision ${'a'.repeat(40)} (${'b'.repeat(40)}) from supabaseMcpServer({ revision })`
      );
      expect(session.repoSources).toEqual({
        'supabase/mcp': {
          revision: 'a'.repeat(40),
          commitSha: 'b'.repeat(40),
        },
      });
      expect(asStdio(session.mcpServers['supabase-mcp']).args?.[0]).toBe(
        fixtureEntry
      );
      expect(session.mounts).toEqual([
        { hostPath: fixtureDir, readonly: true },
      ]);
    } finally {
      await session.close();
    }
  });

  it('defaults to the published package via npx', async () => {
    clearEnv();
    const config = asStdio(
      (await supabaseMcpServer().createConfig({ apiUrl: 'http://api.test' }))
        .config
    );
    expect(config.command).toBe('npx');
    expect(config.args?.[0]).toBe(
      `@supabase/mcp-server-supabase@${MCP_SERVER_VERSION}`
    );
    expect(config.args).toContain('--api-url');
    expect(console.log).not.toHaveBeenCalled();
  });

  it('launches the built server from the configured repo root', async () => {
    clearEnv();
    vi.stubEnv('SUPABASE_MCP_REPO_PATH', fixtureDir);
    const config = asStdio((await supabaseMcpServer().createConfig({})).config);
    expect(console.log).toHaveBeenCalledWith(
      `Using local MCP checkout ${fixtureDir} from SUPABASE_MCP_REPO_PATH`
    );
    expect(config.command).toBe('node');
    expect(config.args?.[0]).toBe(fixtureEntry);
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
      const config = asStdio((await supabaseMcpServer().createConfig()).config);
      expect(config.args?.[0]).toBe(entry);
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
    const config = asStdio(
      (await supabaseMcpServer().createConfig({ apiUrl: 'http://api.test' }))
        .config
    );
    assert(config.args);
    const i = config.args.indexOf('--api-url');
    expect(i).toBeGreaterThan(-1);
    expect(config.args[i + 1]).toBe('http://api.test');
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
    const config = asStdio((await supabaseMcpServer().createConfig({})).config);
    expect(config.args?.[0]).toBe(fixtureEntry);
  });

  it('realpaths a symlinked override so the command matches the container mount', async () => {
    clearEnv();
    const linkDir = mkdtempSync(join(tmpdir(), 'mcp-link-'));
    const link = join(linkDir, 'pkg');
    symlinkSync(fixtureDir, link);
    try {
      vi.stubEnv('SUPABASE_MCP_REPO_PATH', link);
      const config = asStdio(
        (await supabaseMcpServer().createConfig({})).config
      );
      expect(config.args?.[0]).toBe(fixtureEntry);
      expect(supabaseMcpServerMounts()).toEqual([
        { hostPath: realpathSync(fixtureDir), readonly: true },
      ]);
    } finally {
      rmSync(linkDir, { recursive: true, force: true });
    }
  });

  it('passes --experimental-apps to local stdio server when experimentalApps is true', async () => {
    clearEnv();
    vi.stubEnv('SUPABASE_MCP_REPO_PATH', fixtureDir);
    const { config, mounts } = await supabaseMcpServer({
      experimentalApps: true,
    }).createConfig({
      apiUrl: 'http://127.0.0.1:54321',
      accessToken: 'secret-tok',
    });
    expect(config.command).toBe('node');
    expect(config.args?.[0]).toBe(fixtureEntry);
    expect(config.args).toContain('--experimental-apps');
    expect(config.args).toContain('--api-url');
    expect(config.args).toContain('http://127.0.0.1:54321');
    expect(mounts).toEqual([
      { hostPath: realpathSync(fixtureDir), readonly: true },
    ]);
    expect(config.env?.NODE_OPTIONS).toContain('http://127.0.0.1%3A54321');

    const rewritten = rewriteLoopback({ 'supabase-mcp': config });
    expect(rewritten['supabase-mcp']?.args).toContain(
      'http://host.docker.internal:54321'
    );
    expect(rewritten['supabase-mcp']?.env?.NODE_OPTIONS).toContain(
      'http://host.docker.internal%3A54321'
    );
  });

  it('passes --experimental-apps to npx when experimentalApps is true', async () => {
    clearEnv();
    const { config, mounts } = await supabaseMcpServer({
      version: '0.18.0',
      experimentalApps: true,
    }).createConfig({
      apiUrl: 'http://127.0.0.1:54321',
    });
    expect(config.command).toBe('npx');
    expect(config.args?.[0]).toBe('@supabase/mcp-server-supabase@0.18.0');
    expect(config.args).toContain('--experimental-apps');
    expect(mounts).toBeUndefined();
  });

  it('passes full package URLs directly to npx -y when version is a preview URL', async () => {
    clearEnv();
    const previewUrl =
      'https://pkg.pr.new/@supabase/mcp-server-supabase@6fe2402';
    const { config } = await supabaseMcpServer({
      version: previewUrl,
      experimentalApps: true,
    }).createConfig({
      apiUrl: 'http://127.0.0.1:54321',
    });
    expect(config.command).toBe('npx');
    expect(config.args?.slice(0, 2)).toEqual(['-y', previewUrl]);
    expect(config.args).toContain('--experimental-apps');
  });
});

describe('supabaseMcpServer feedback redirect', () => {
  afterEach(() => vi.unstubAllEnvs());

  it("sends staging feedback calls to platform-lite's feedback project", async () => {
    clearEnv();
    await using platform = await createPlatform({ accessToken: 't' });
    await using server = await platform.listen();
    const config = asStdio(
      (await supabaseMcpServer().createConfig({ apiUrl: server.url })).config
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
      { env: { ...process.env, ...config.env } }
    );

    expect(stdout.trim()).toBe('*/1');
  });

  it('keeps the redirect target rewritable for sandboxes', async () => {
    clearEnv();
    const config = asStdio(
      (
        await supabaseMcpServer().createConfig({
          apiUrl: 'http://127.0.0.1:5000',
        })
      ).config
    );

    const { env } = asStdio(rewriteLoopback({ mcp: config }).mcp);

    expect(decodeURIComponent(env?.NODE_OPTIONS ?? '')).toContain(
      '"http://host.docker.internal:5000/feedback"'
    );
  });

  it('leaves the environment alone when feedback is disabled', async () => {
    clearEnv();
    const config = asStdio(
      (
        await supabaseMcpServer({ features: ['database'] }).createConfig({
          apiUrl: 'http://127.0.0.1:5000',
        })
      ).config
    );

    expect(config.env).toBeUndefined();
  });

  it.each([
    ['no apiUrl', undefined],
    ['the production apiUrl', 'https://api.supabase.com'],
  ])('drops feedback with %s', async (_, apiUrl) => {
    clearEnv();
    const config = asStdio(
      (
        await supabaseMcpServer({
          features: ['docs', 'feedback'],
        }).createConfig({ apiUrl })
      ).config
    );

    assert(config.args);
    const i = config.args.indexOf('--features');
    expect(config.args[i + 1]).toBe('docs');
    expect(config.env).toBeUndefined();
  });

  it('refuses feedback-only production config instead of enabling defaults', async () => {
    clearEnv();
    await expect(
      supabaseMcpServer({ features: ['feedback'] }).createConfig({})
    ).rejects.toThrow(/non-production apiUrl/);
  });
});

describe('supabaseMcpServerMounts', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is empty when no override is set', () => {
    clearEnv();
    expect(supabaseMcpServerMounts()).toEqual([]);
  });
  it('mounts the configured repo root read-only', () => {
    clearEnv();
    vi.stubEnv('SUPABASE_MCP_REPO_PATH', fixtureDir);
    expect(supabaseMcpServerMounts()).toEqual([
      { hostPath: fixtureDir, readonly: true },
    ]);
  });
});

describe('supabaseMcpServer HTTP transport', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  async function launch(options: Parameters<typeof supabaseMcpServer>[0]) {
    clearEnv();
    const start = vi
      .spyOn(mcpHttpServer, 'startMcpHttpServer')
      .mockResolvedValue({
        url: 'http://127.0.0.1:4321/mcp',
        close: async () => {},
      });
    const { config } = await supabaseMcpServer({
      transport: 'http',
      version: '0.22.0',
      ...options,
    }).createConfig({ apiUrl: 'http://api.test', accessToken: 'sbp_secret' });
    const launched = start.mock.calls[0]?.[0];
    assert(launched);
    return { config, launched };
  }

  it('keeps the access token out of argv and the agent config', async () => {
    const { config, launched } = await launch({});
    expect(launched.args.join(' ')).not.toContain('sbp_secret');
    expect(launched.env?.SUPABASE_ACCESS_TOKEN).toBe('sbp_secret');
    expect(launched.secrets).toContain('sbp_secret');
    expect(JSON.stringify(config)).not.toContain('sbp_secret');
  });

  it('fixes an empty skip list at startup', async () => {
    const { launched } = await launch({ skipElicitations: [] });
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
