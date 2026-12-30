import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { CommandResult } from '../../index.js';
import type { AgentSandbox } from '../types.js';
import * as guard from './mcp-apps-guard.js';
import {
  REQUIRED_SERVERS_ENV,
  STATUS_FILE_ENV,
  buildPiAdapterConfig,
  buildPiMcpConfig,
  createPiRunner,
  providerForModel,
} from './runner.js';

const ok: CommandResult = { ok: true, exitCode: 0, stdout: '', stderr: '' };

/** Every command run, plus the decoded contents of each `writeSandboxFile`. */
function fakeSandbox(respond: (cmd: string) => CommandResult = () => ok) {
  const commands: { cmd: string; env?: Record<string, string> }[] = [];
  const files = new Map<string, string>();
  const sandbox: AgentSandbox = {
    workspace: '/w',
    exec: async (cmd, options) => {
      const write = /^printf %s '([^']*)' \| base64 -d > (.+)$/.exec(cmd);
      if (write) {
        files.set(write[2], Buffer.from(write[1], 'base64').toString('utf8'));
        return ok;
      }
      commands.push({ cmd, env: options?.env });
      return respond(cmd);
    },
    readFile: async () => '',
    copyToHost: async () => {},
  };
  return { sandbox, commands, files };
}

function assistantEnd(stopReason: string, usage?: Record<string, number>) {
  return JSON.stringify({
    type: 'message_end',
    message: { role: 'assistant', stopReason, usage },
  });
}

describe('pi runner provider', () => {
  it('resolves the provider and API key env var from the model prefix', () => {
    expect(providerForModel('openai/gpt-6-luna')).toBe('openai');
    expect(createPiRunner('anthropic/claude-sonnet-5-5').apiKeyEnvVar).toBe(
      'ANTHROPIC_API_KEY'
    );
  });

  it('rejects providers it has no API key env var for', () => {
    expect(() => providerForModel('google/gemini-3')).toThrow(/google/);
    expect(() => providerForModel('gpt-6-luna')).toThrow();
  });
});

describe('buildPiMcpConfig', () => {
  it('maps stdio and HTTP servers with direct exposure and the protocol', () => {
    const config = JSON.parse(
      buildPiMcpConfig(
        {
          local: { command: 'npx', args: ['srv'], env: { A: '1' } },
          remote: {
            type: 'http',
            url: 'http://host.docker.internal:9/mcp?features=docs',
            headers: { Authorization: 'Bearer t' },
          },
        },
        '2026-07-28'
      )
    );
    expect(config).toEqual({
      mcpServers: {
        local: {
          command: 'npx',
          args: ['srv'],
          env: { A: '1' },
          exposure: 'direct',
          protocol: '2026-07-28',
        },
        remote: {
          url: 'http://host.docker.internal:9/mcp?features=docs',
          headers: { Authorization: 'Bearer t' },
          exposure: 'direct',
          protocol: '2026-07-28',
        },
      },
    });
  });

  it("leaves the protocol to Pi's default when unset", () => {
    const config = JSON.parse(buildPiMcpConfig({ s: { command: 'srv' } }));
    expect(config.mcpServers.s).not.toHaveProperty('protocol');
  });
});

describe('buildPiAdapterConfig', () => {
  it('maps servers to eager direct tools without resource tools', () => {
    const config = JSON.parse(
      buildPiAdapterConfig(
        {
          remote: {
            type: 'http',
            url: 'http://h:9/mcp',
            headers: { Authorization: 'Bearer t' },
          },
        },
        '2026-07-28'
      )
    );
    expect(config.mcpServers.remote).toEqual({
      url: 'http://h:9/mcp',
      headers: { Authorization: 'Bearer t' },
      directTools: true,
      lifecycle: 'eager',
      protocolVersion: '2026-07-28',
    });
    expect(config.settings).toMatchObject({
      disableProxyTool: true,
      exposeResources: false,
    });
  });
});

describe('pi runner exec', () => {
  function run(
    options: Parameters<typeof createPiRunner>[1],
    reasoningEffort?: 'high',
    respond?: (cmd: string) => CommandResult
  ) {
    const { sandbox, commands, files } = fakeSandbox(respond);
    const result = createPiRunner('openai/gpt-6-luna', options).exec({
      sandbox,
      model: 'openai/gpt-6-luna',
      apiKey: 'sk',
      userPromptPath: '/u',
      mcpServers: { 'supabase-mcp': { command: 'srv' } },
      reasoningEffort,
      timeoutSec: 1,
    });
    const piRun = () => commands.find((c) => c.cmd.includes(' --mode json'));
    return { result, piRun, commands, files };
  }

  it('runs pi headless with the model, effort, approval, and key', async () => {
    const { result, piRun, files } = await run({}, 'high');
    await result;
    expect(piRun()?.cmd).toContain(`-p "$(cat /u)"`);
    expect(piRun()?.cmd).toContain(`--model 'openai/gpt-6-luna'`);
    expect(piRun()?.cmd).toContain(`--thinking 'high'`);
    expect(piRun()?.cmd).toContain('--approve');
    expect(piRun()?.cmd).not.toContain(' -e ');
    expect(piRun()?.env).toEqual({
      OPENAI_API_KEY: 'sk',
      PI_SKIP_VERSION_CHECK: '1',
    });
    expect(
      JSON.parse(files.get('"$HOME/.pi/agent"/mcp.json') ?? '{}').mcpServers
    ).toHaveProperty('supabase-mcp');
  });

  it('omits --thinking without a reasoning effort', async () => {
    const { result, piRun } = await run({});
    await result;
    expect(piRun()?.cmd).not.toContain('--thinking');
  });

  it('fails before the model call when built-in MCP cannot connect', async () => {
    const list = {
      servers: [
        {
          name: 'supabase-mcp',
          transport: 'http://h/mcp?token=secret',
          state: 'failed',
          error: 'fetch failed',
        },
      ],
    };
    const { result, piRun } = await run({}, undefined, (cmd) =>
      cmd.endsWith(' mcp list --json')
        ? { ok: false, exitCode: 1, stdout: JSON.stringify(list), stderr: '' }
        : ok
    );
    // Names and states only: the transport can carry credentials.
    await expect(result).rejects.toThrow(
      /^Pi could not connect to its MCP servers: supabase-mcp \(failed\)$/
    );
    expect(piRun()).toBeUndefined();
  });

  /** Answers the Pi run with `pi` and the status-file read with what the guard wrote. */
  const guardRun =
    (status: guard.GuardStatus | undefined, pi: CommandResult = ok) =>
    (cmd: string): CommandResult =>
      cmd.startsWith('cat ')
        ? status
          ? { ...ok, stdout: JSON.stringify(status) }
          : { ok: false, exitCode: 1, stdout: '', stderr: 'No such file' }
        : cmd.includes(' --mode json')
          ? pi
          : ok;
  const ready = guardRun({ ready: true, notReady: [] });

  it('runs MCP Apps through pi-mcp-adapter and its guard, headless', async () => {
    const { result, piRun, commands, files } = await run(
      { mcpApps: true },
      undefined,
      ready
    );
    await result;
    expect(piRun()?.cmd).toMatch(
      /^PI_MCP_STATUS_FILE="\$HOME\/\.eval"\/pi-adapter\/mcp-status\.json .* --no-mcp -e "\$HOME\/\.eval"\/pi-adapter\/node_modules\/pi-mcp-adapter\/index\.ts -e "\$HOME\/\.eval"\/pi-adapter\/mcp-apps-guard\.ts /
    );
    expect(piRun()?.env).toMatchObject({
      MCP_UI_VIEWER: 'none',
      PI_MCP_CONFIG_MODE: 'exclusive',
      [REQUIRED_SERVERS_ENV]: '["supabase-mcp"]',
    });
    // A status file from an earlier attempt must not count.
    expect(commands[0].cmd).toContain(
      'rm -f "$HOME/.eval"/pi-adapter/mcp-status.json'
    );
    expect(commands.some((c) => c.cmd.includes(' mcp list'))).toBe(false);
    expect(files.has('"$HOME/.pi/agent"/mcp-adapter.json')).toBe(true);
    expect(files.has('"$HOME/.pi/agent"/mcp.json')).toBe(false);
  });

  const failed = (stderr: string) => ({
    ok: false,
    exitCode: 1,
    stdout: '',
    stderr,
  });

  it.each([
    [
      'the guard reports a server',
      guardRun({ ready: false, notReady: ['supabase-mcp (failed)'] }),
      'supabase-mcp (failed)',
    ],
    [
      'an extension fails to load',
      guardRun(
        undefined,
        failed(
          '\x1b[31mError: Failed to load extension "/x/index.ts": boom\x1b[39m\n'
        )
      ),
      'an extension failed to load',
    ],
    [
      'only stderr claims readiness',
      guardRun(
        undefined,
        failed(
          'MCP: Failed to connect to s: GET http://h/mcp?token=SECRET\nMCP: required servers ready: supabase-mcp\n'
        )
      ),
      'no MCP readiness signal (exit 1)',
    ],
  ])('fails unscored when %s', async (_, respond, reason) => {
    const { result } = await run({ mcpApps: true }, undefined, respond);
    await expect(result).rejects.toMatchObject({
      message: `Pi MCP startup failed: ${reason}`,
    });
  });

  it('requires a server for MCP Apps', async () => {
    const { sandbox } = fakeSandbox();
    await expect(
      createPiRunner('openai/gpt-6-luna', { mcpApps: true }).exec({
        sandbox,
        model: 'openai/gpt-6-luna',
        apiKey: 'sk',
        userPromptPath: '/u',
        mcpServers: {},
        timeoutSec: 1,
      })
    ).rejects.toThrow('Pi MCP Apps needs at least one MCP server');
  });

  it('leaves non-zero exits after startup to the stop reason', async () => {
    const late = failed('Extension error (x): late\n');
    const { result } = await run(
      { mcpApps: true },
      undefined,
      guardRun({ ready: true, notReady: [] }, late)
    );
    await expect(result).resolves.toMatchObject({ command: late });
  });
});

describe('pi runner install', () => {
  it('installs pi-mcp-adapter and stages the guard next to it for MCP Apps', async () => {
    const { sandbox, commands, files } = fakeSandbox();
    await createPiRunner('openai/gpt-6-luna', { mcpApps: true }).install(
      sandbox,
      '1.8.0',
      'sk'
    );
    expect(commands.map((c) => c.cmd)).toEqual([
      expect.stringContaining('@earendil-works/pi-coding-agent@1.8.0'),
      'npm install --ignore-scripts --prefix "$HOME/.eval"/pi-adapter pi-mcp-adapter@7.0.1',
    ]);
    expect(files.get('"$HOME/.eval"/pi-adapter/mcp-apps-guard.ts')).toBe(
      readFileSync(new URL('./mcp-apps-guard.ts', import.meta.url), 'utf8')
    );
  });

  it('installs only Pi without MCP Apps', async () => {
    const { sandbox, commands } = fakeSandbox();
    await createPiRunner('openai/gpt-6-luna').install(sandbox, '1.8.0', 'sk');
    expect(commands).toHaveLength(1);
  });
});

describe('guard env names', () => {
  it("match the guard's", () => {
    expect([REQUIRED_SERVERS_ENV, STATUS_FILE_ENV]).toEqual([
      guard.REQUIRED_SERVERS_ENV,
      guard.STATUS_FILE_ENV,
    ]);
  });
});

describe('pi runner results', () => {
  const runner = createPiRunner('openai/gpt-6-luna');

  it('derives the stop reason from the last assistant message', () => {
    const failed: CommandResult = { ...ok, ok: false, exitCode: 1 };
    expect(runner.deriveStopReason(assistantEnd('stop'), failed)).toBe('stop');
    expect(runner.deriveStopReason(assistantEnd('length'), ok)).toBe('length');
    // A trailing toolUse means the loop was cut off; the process says why.
    expect(runner.deriveStopReason(assistantEnd('toolUse'), failed)).toBe(
      'error_exit_1'
    );
    expect(runner.deriveStopReason('', ok)).toBe('stop');
  });

  it('counts assistant responses and sums their usage, cache included', () => {
    const raw = [
      assistantEnd('toolUse', {
        input: 100,
        cacheRead: 20,
        cacheWrite: 5,
        output: 7,
      }),
      JSON.stringify({ type: 'message_end', message: { role: 'toolResult' } }),
      assistantEnd('stop', { input: 10, cacheRead: 100, output: 3 }),
    ].join('\n');
    expect(runner.extractStepCount!(raw)).toBe(2);
    expect(runner.extractUsage!(raw, 'openai/gpt-6-luna')).toEqual([
      {
        model: 'openai/gpt-6-luna',
        inputTokens: 235,
        cacheReadInputTokens: 120,
        cacheWriteInputTokens: 5,
        outputTokens: 10,
      },
    ]);
    expect(runner.extractUsage!('', 'openai/gpt-6-luna')).toBeUndefined();
  });
});
