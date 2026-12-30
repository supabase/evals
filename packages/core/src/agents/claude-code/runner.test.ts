import { describe, expect, it } from 'vitest';
import { claudeCodeRunner } from './runner.js';
import type { CommandResult } from '../../index.js';

const ok: CommandResult = { ok: true, exitCode: 0, stdout: '', stderr: '' };
const timedOut: CommandResult = {
  ok: false,
  exitCode: 124,
  stdout: '',
  stderr: '[command timed out after 540s and was terminated]',
};
const failed: CommandResult = {
  ok: false,
  exitCode: 1,
  stdout: '',
  stderr: 'boom',
};

/** A minimal `--output-format stream-json` stdout: init line + result line. */
function streamJson(subtype: string, isError = false): string {
  return [
    JSON.stringify({
      type: 'system',
      subtype: 'init',
      session_id: 's1',
      model: 'claude-haiku-4-5',
    }),
    JSON.stringify({
      type: 'result',
      subtype,
      is_error: isError,
      result: 'all done',
      num_turns: 3,
      session_id: 's1',
    }),
  ].join('\n');
}

/** The `claude` invocation from one exec, with a fake sandbox. */
async function captureRunCommand(
  runner: typeof claudeCodeRunner = claudeCodeRunner
): Promise<string> {
  let runCommand = '';
  await runner.exec({
    sandbox: {
      workspace: '/w',
      exec: async (cmd) => {
        if (cmd.includes('/bin/claude')) runCommand = cmd;
        return ok;
      },
      readFile: async () => '',
      copyToHost: async () => {},
    },
    model: 'claude-sonnet-4-6',
    apiKey: 'k',
    userPromptPath: '"$HOME/.eval/user-prompt.txt"',
    mcpServers: {},
    timeoutSec: 1,
  });
  return runCommand;
}

describe('claudeCodeRunner.exec', () => {
  it("pipes the task in and leaves Claude Code's own system prompt intact", async () => {
    const command = await captureRunCommand();
    expect(command).toContain('cat "$HOME/.eval/user-prompt.txt" |');
    expect(command).not.toContain('system-prompt');
  });

  it('turns off every built-in tool when tools is empty', async () => {
    const command = await captureRunCommand({ ...claudeCodeRunner, tools: [] });
    expect(command).toContain("--tools ''");
  });

  it('keeps the full built-in toolset when tools is omitted', async () => {
    const command = await captureRunCommand();
    expect(command).not.toContain('--tools');
  });
});

describe('claudeCodeRunner.deriveStopReason', () => {
  const derive = claudeCodeRunner.deriveStopReason!;

  it('maps a successful result event to a normal stop', () => {
    expect(derive(streamJson('success'), ok)).toBe('stop');
  });

  it.each([failed, ok])(
    'honors is_error on a success result even with exit code $exitCode',
    (command) => {
      // Claude Code 2.1.310 emits this combination on an API 400.
      expect(derive(streamJson('success', true), command)).toBe('error');
    }
  );

  it('uses only the final result flag, preserving a later success', () => {
    const raw = [streamJson('success', true), streamJson('success')].join('\n');
    expect(derive(raw, ok)).toBe('stop');
  });

  it('honors an explicit result error even without a subtype', () => {
    const raw = JSON.stringify({ type: 'result', is_error: true });
    expect(derive(raw, ok)).toBe('error');
  });

  it('surfaces non-success result subtypes verbatim', () => {
    expect(derive(streamJson('error_max_turns', true), ok)).toBe(
      'error_max_turns'
    );
  });

  it('falls back to the process result when there is no result event', () => {
    expect(derive(undefined, timedOut)).toBe('timeout');
    expect(derive('not json\n', failed)).toBe('error_exit_1');
    expect(derive(undefined, ok)).toBe('stop');
  });
});

describe('claudeCodeRunner.extractUsage', () => {
  const extract = claudeCodeRunner.extractUsage!;

  it('adds cache into input, one entry per model', () => {
    const raw = [
      JSON.stringify({ type: 'system', subtype: 'init' }),
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        usage: { input_tokens: 10, output_tokens: 40 },
        modelUsage: {
          'claude-sonnet-5-5': {
            inputTokens: 10,
            cacheCreationInputTokens: 200,
            cacheReadInputTokens: 3000,
            outputTokens: 40,
            costUSD: 0.05,
          },
          'claude-haiku-4-5-20251001': {
            inputTokens: 520,
            cacheCreationInputTokens: 0,
            cacheReadInputTokens: 0,
            outputTokens: 13,
            costUSD: 0.0006,
          },
        },
      }),
    ].join('\n');
    expect(extract(raw, 'claude-sonnet-5-5')).toEqual([
      {
        model: 'claude-sonnet-5-5',
        inputTokens: 3210,
        cacheReadInputTokens: 3000,
        cacheWriteInputTokens: 200,
        outputTokens: 40,
      },
      {
        model: 'claude-haiku-4-5-20251001',
        inputTokens: 520,
        cacheReadInputTokens: 0,
        cacheWriteInputTokens: 0,
        outputTokens: 13,
      },
    ]);
  });

  it('returns undefined without modelUsage', () => {
    expect(extract(undefined, 'claude-sonnet-5-5')).toBeUndefined();
    expect(extract('not json\n', 'claude-sonnet-5-5')).toBeUndefined();
    expect(
      extract(
        JSON.stringify({ type: 'result', subtype: 'success' }),
        'claude-sonnet-5-5'
      )
    ).toBeUndefined();
  });
});

describe('claudeCodeRunner.extractStepCount', () => {
  const extract = claudeCodeRunner.extractStepCount!;

  it('reads num_turns off the result event', () => {
    expect(extract(streamJson('success'))).toBe(3);
    expect(extract(undefined)).toBeUndefined();
  });
});
