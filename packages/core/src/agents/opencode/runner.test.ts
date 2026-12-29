import { describe, expect, it, vi } from 'vitest';
import type { CommandResult } from '../../index.js';
import type { ReasoningEffortLevel } from '../../eval-metadata.js';
import {
  buildOpencodeConfig,
  createOpencodeRunner,
  providerForModel,
} from './runner.js';

/** A run's terminal records: a mid-run `step_finish` (tool-calls) then the final one. */
const SESSION = [
  JSON.stringify({
    type: 'step_finish',
    part: { type: 'step-finish', reason: 'tool-calls' },
  }),
  JSON.stringify({ type: 'text', part: { type: 'text', text: 'Done.' } }),
  JSON.stringify({
    type: 'step_finish',
    part: { type: 'step-finish', reason: 'stop' },
  }),
].join('\n');

describe('opencode runner', () => {
  it("resolves the results-metadata provider from the slug's vendor prefix", () => {
    expect(providerForModel('anthropic/claude-sonnet-5-5')).toBe('anthropic');
    expect(providerForModel('openai/gpt-5.4')).toBe('openai');
    expect(providerForModel('moonshotai/kimi-k3')).toBe('moonshotai');
    expect(providerForModel('alibaba/qwen4-35b-a3b')).toBe('alibaba');
    expect(providerForModel('meta/muse-glimmer-1.5')).toBe('meta');
  });

  it('skips the catalog refresh for Kimi', async () => {
    const runner = createOpencodeRunner('moonshotai/kimi-k3');
    const exec = vi.fn().mockResolvedValue({ ok: true });
    await runner.install(
      { workspace: '/w', exec, readFile: vi.fn(), copyToHost: vi.fn() },
      runner.defaultCliVersion,
      'key'
    );
    expect(exec).not.toHaveBeenCalledWith(
      expect.stringContaining('models vercel --refresh'),
      expect.anything()
    );
  });

  it.each([
    ['alibaba/qwen4-35b-a3b', false, '', 'OpenCode model refresh failed'],
    [
      'alibaba/qwen4-35b-a3b',
      true,
      'vercel/alibaba/qwen4-max',
      'OpenCode model missing after refresh',
    ],
    [
      'alibaba/qwen4-35b-a3b',
      true,
      'vercel/alibaba/qwen4-35b-a3b\n',
      undefined,
    ],
    [
      'meta/muse-glimmer-1.5',
      true,
      'vercel/meta/muse-glimmer-1.5\n',
      undefined,
    ],
  ])(
    'checks the refreshed catalog for %s (ok=%s, models=%s)',
    async (model, ok, stdout, error) => {
      const runner = createOpencodeRunner(model);
      const exec = vi
        .fn()
        .mockResolvedValueOnce({ ok: true })
        .mockResolvedValueOnce({ ok, stdout, stderr: '' });
      const install = runner.install(
        { workspace: '/w', exec, readFile: vi.fn(), copyToHost: vi.fn() },
        runner.defaultCliVersion,
        'key'
      );
      if (error) await expect(install).rejects.toThrow(error);
      else await expect(install).resolves.toBeUndefined();
      expect(exec).toHaveBeenLastCalledWith(
        expect.stringContaining('models vercel --refresh'),
        expect.objectContaining({
          env: expect.objectContaining({ AI_GATEWAY_API_KEY: 'key' }),
        })
      );
    }
  );

  it('throws a clear error for a vendor missing from the provider enum', () => {
    expect(() => providerForModel('mistral/some-model')).toThrowError(
      /Unsupported model vendor in "mistral\/some-model".*anthropic, openai, moonshotai, spacexai, alibaba/
    );
  });

  it('carries the provider on the runner for experiment display metadata', () => {
    expect(createOpencodeRunner('openai/gpt-5.4').modelProvider).toBe('openai');
    expect(createOpencodeRunner('moonshotai/kimi-k3').modelProvider).toBe(
      'moonshotai'
    );
  });

  it('deriveStopReason reads the terminal step_finish reason', () => {
    const runner = createOpencodeRunner('anthropic/claude-sonnet-5-5');
    const ok = { ok: true, exitCode: 0, stdout: '', stderr: '' };
    expect(runner.deriveStopReason!(SESSION, ok)).toBe('stop');
    // A non-stop terminal reason is surfaced verbatim.
    const length = JSON.stringify({
      type: 'step_finish',
      part: { reason: 'length' },
    });
    expect(runner.deriveStopReason!(length, ok)).toBe('length');
    // An error event wins regardless of exit code.
    const errored = JSON.stringify({
      type: 'error',
      error: { message: 'model overloaded' },
    });
    expect(runner.deriveStopReason!(errored, ok)).toBe('error');
  });

  it("builds opencode's MCP config shape from harness server configs", () => {
    const config = JSON.parse(
      buildOpencodeConfig({
        supabase: { command: 'npx', args: ['-y', 'srv'], env: { TOKEN: 't' } },
        docs: { command: 'docs-server' },
      })
    );
    expect(config.mcp).toEqual({
      supabase: {
        type: 'local',
        command: ['npx', '-y', 'srv'],
        enabled: true,
        environment: { TOKEN: 't' },
      },
      // No env → no `environment` key.
      docs: { type: 'local', command: ['docs-server'], enabled: true },
    });
  });

  it('maps HTTP MCP servers to remote entries', () => {
    const config = JSON.parse(
      buildOpencodeConfig({
        supabase: {
          type: 'http',
          url: 'http://host.docker.internal:4000/mcp',
          headers: { Authorization: 'Bearer t' },
        },
      })
    );
    expect(config.mcp.supabase).toEqual({
      type: 'remote',
      url: 'http://host.docker.internal:4000/mcp',
      enabled: true,
      headers: { Authorization: 'Bearer t' },
    });
  });

  it('disables the title agent', () => {
    // Title agent could otherwise call a different vendor
    const config = JSON.parse(buildOpencodeConfig({}));
    expect(config.agent).toEqual({ title: { disable: true } });
  });
});

describe('opencode runner extractUsage', () => {
  const extract = createOpencodeRunner('anthropic/claude-sonnet-5-5')
    .extractUsage!;

  it('adds cache into input and reasoning into output', () => {
    const raw = [
      JSON.stringify({
        type: 'step_finish',
        part: {
          type: 'step-finish',
          reason: 'tool-calls',
          tokens: {
            input: 100,
            output: 20,
            reasoning: 5,
            cache: { read: 40, write: 10 },
          },
        },
      }),
      JSON.stringify({ type: 'text', part: { type: 'text', text: 'Done.' } }),
      JSON.stringify({
        type: 'step_finish',
        part: {
          type: 'step-finish',
          reason: 'stop',
          tokens: {
            input: 200,
            output: 30,
            reasoning: 0,
            cache: { read: 90, write: 0 },
          },
        },
      }),
    ].join('\n');
    expect(extract(raw, 'anthropic/claude-sonnet-5-5')).toEqual([
      {
        model: 'anthropic/claude-sonnet-5-5',
        inputTokens: 440,
        cacheReadInputTokens: 130,
        cacheWriteInputTokens: 10,
        outputTokens: 55,
      },
    ]);
  });

  it('returns undefined without usage', () => {
    expect(extract(undefined, 'anthropic/claude-sonnet-5-5')).toBeUndefined();
    expect(
      extract('not json\n', 'anthropic/claude-sonnet-5-5')
    ).toBeUndefined();
    expect(
      extract(
        JSON.stringify({
          type: 'step_finish',
          part: { type: 'step-finish', reason: 'stop' },
        }),
        'anthropic/claude-sonnet-5-5'
      )
    ).toBeUndefined();
  });
});

/** Capture the `--model` flag, run env, and written config from one exec. */
async function captureExec(
  model: string,
  opts: { mcp?: boolean; reasoningEffort?: ReasoningEffortLevel } = {}
): Promise<{
  runCommand: string;
  runEnv: Record<string, string> | undefined;
  config: Record<string, unknown> | undefined;
}> {
  const ok: CommandResult = { ok: true, exitCode: 0, stdout: '', stderr: '' };
  let runCommand = '';
  let runEnv: Record<string, string> | undefined;
  let config: Record<string, unknown> | undefined;
  await createOpencodeRunner(model).exec({
    sandbox: {
      workspace: '/w',
      exec: async (cmd, options) => {
        const write = /^printf %s '([^']+)'/.exec(cmd);
        if (write) {
          config = JSON.parse(Buffer.from(write[1], 'base64').toString('utf8'));
        } else if (cmd.includes(' run ')) {
          runCommand = cmd;
          runEnv = options?.env;
        }
        return ok;
      },
      readFile: async () => '',
      copyToHost: async () => {},
    },
    model,
    reasoningEffort: opts.reasoningEffort,
    apiKey: 'gw-key',
    userPromptPath: '/u',
    mcpServers: opts.mcp ? { supabase: { command: 'srv' } } : {},
    timeoutSec: 1,
  });
  return { runCommand, runEnv, config };
}

describe('opencode runner exec routing', () => {
  it("routes the model through opencode's native vercel provider with the gateway key", async () => {
    const { runCommand, runEnv, config } = await captureExec(
      'moonshotai/kimi-k3',
      { mcp: true }
    );
    // Model is addressed under the vercel provider; the gateway slug stays intact.
    expect(runCommand).toContain("--model 'vercel/moonshotai/kimi-k3'");
    expect(runCommand).not.toContain('--variant');
    expect(runEnv).toEqual({
      AI_GATEWAY_API_KEY: 'gw-key',
      OPENCODE_DISABLE_AUTOUPDATE: '1',
    });
    expect(config?.mcp).toHaveProperty('supabase');
  });

  it('passes the requested reasoning effort as an OpenCode variant', async () => {
    const { runCommand } = await captureExec('alibaba/qwen4-35b-a3b', {
      reasoningEffort: 'high',
    });
    expect(runCommand).toContain("--variant 'high'");
  });

  it('still writes the config (to disable the title agent) with no MCP servers', async () => {
    const { runCommand, config } = await captureExec('moonshotai/kimi-k3');
    expect(config?.agent).toEqual({ title: { disable: true } });
    expect(config?.mcp).toEqual({});
    expect(runCommand).toContain('OPENCODE_CONFIG=');
  });

  it('sends the task alone as the message', async () => {
    // opencode has no system-prompt flag, so anything else here would land on
    // the user message. Nothing is prepended.
    const { runCommand } = await captureExec('moonshotai/kimi-k3');
    expect(runCommand).toContain('"$(cat /u)"');
    expect(runCommand).not.toContain('system-prompt');
  });
});

describe('opencode runner extractStepCount', () => {
  const extract = createOpencodeRunner('anthropic/claude-sonnet-5-5')
    .extractStepCount!;

  it('counts step_finish records', () => {
    expect(extract(SESSION)).toBe(2);
    expect(extract(undefined)).toBeUndefined();
  });
});
