import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { CommandResult } from '../../index.js';
import type { AgentSandbox } from '../types.js';
import { piMcpAppsExtension } from './index.js';
import {
  buildPiMcpConfig,
  createPiRunner,
  providerForModel,
  type PiExtension,
} from './runner.js';

const ok: CommandResult = { ok: true, exitCode: 0, stdout: '', stderr: '' };

/** Every command run, plus the decoded contents of each `writeSandboxFile`. */
function fakeSandbox() {
  const commands: { cmd: string; env?: Record<string, string> }[] = [];
  const files = new Map<string, string>();
  const sandbox: AgentSandbox = {
    workspace: '/w',
    exec: async (cmd, options) => {
      const write = /^printf %s '([^']*)' \| base64 -d > (.+)$/.exec(cmd);
      if (write) {
        files.set(write[2], Buffer.from(write[1], 'base64').toString('utf8'));
      } else {
        commands.push({ cmd, env: options?.env });
      }
      return ok;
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

describe('pi runner exec', () => {
  async function run(
    options: Parameters<typeof createPiRunner>[1],
    reasoningEffort?: 'high'
  ) {
    const { sandbox, commands, files } = fakeSandbox();
    await createPiRunner('openai/gpt-6-luna', options).exec({
      sandbox,
      model: 'openai/gpt-6-luna',
      apiKey: 'sk',
      userPromptPath: '/u',
      mcpServers: { 'supabase-mcp': { command: 'srv' } },
      reasoningEffort,
      timeoutSec: 1,
    });
    const piRun = commands.find((c) => c.cmd.includes(' --mode json'));
    return { piRun, files };
  }

  it('runs pi headless with the model, effort, approval, and key', async () => {
    const { piRun, files } = await run({}, 'high');
    expect(piRun?.cmd).toContain(`-p "$(cat /u)"`);
    expect(piRun?.cmd).toContain(`--model 'openai/gpt-6-luna'`);
    expect(piRun?.cmd).toContain(`--thinking 'high'`);
    expect(piRun?.cmd).toContain('--approve');
    expect(piRun?.cmd).not.toContain(' -e ');
    expect(piRun?.env).toEqual({
      OPENAI_API_KEY: 'sk',
      PI_SKIP_VERSION_CHECK: '1',
    });
    expect(
      JSON.parse(files.get('"$HOME/.pi/agent"/mcp.json') ?? '{}').mcpServers
    ).toHaveProperty('supabase-mcp');
  });

  it('omits --thinking without a reasoning effort', async () => {
    const { piRun } = await run({});
    expect(piRun?.cmd).not.toContain('--thinking');
  });

  it("loads each extension with its flags, after Pi's own options", async () => {
    const { piRun } = await run({ extensions: [piMcpAppsExtension] });
    expect(piRun?.cmd).toContain(
      '--no-mcp -e "$HOME/.eval"/pi-extensions/mcp-apps/index.ts'
    );
  });
});

describe('pi runner install', () => {
  it("stages each extension next to Pi's own node_modules", async () => {
    const extension: PiExtension = {
      name: 'probe',
      entry: new URL('./runner.ts', import.meta.url),
    };
    const { sandbox, commands, files } = fakeSandbox();
    await createPiRunner('openai/gpt-6-luna', {
      extensions: [extension],
    }).install(sandbox, '1.8.0', 'sk');
    expect(commands.map((c) => c.cmd).join('\n')).toContain(
      '@earendil-works/pi-coding-agent@1.8.0'
    );
    expect(commands.map((c) => c.cmd)).toContain(
      'mkdir -p "$HOME/.eval"/pi-extensions/probe && ln -sfn "$HOME/.npm-global"/lib/node_modules/@earendil-works/pi-coding-agent/node_modules "$HOME/.eval"/pi-extensions/probe/node_modules'
    );
    expect(files.get('"$HOME/.eval"/pi-extensions/probe/index.ts')).toBe(
      readFileSync(fileURLToPath(extension.entry), 'utf8')
    );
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
