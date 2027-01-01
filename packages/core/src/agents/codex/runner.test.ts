import { describe, expect, it } from 'vitest';
import type { CommandResult } from '../../index.js';
import { codexRunner, countModelResponses } from './runner.js';

const ok: CommandResult = { ok: true, exitCode: 0, stdout: '', stderr: '' };

/** One exec against a fake sandbox that runs every command with `exec`. */
function runExec(exec: (cmd: string) => CommandResult) {
  return codexRunner.exec({
    sandbox: {
      workspace: '/w',
      exec: async (cmd) => exec(cmd),
      readFile: async () => '',
      copyToHost: async () => {},
    },
    model: 'gpt-5.4',
    apiKey: 'k',
    userPromptPath: '"$HOME/.eval/user-prompt.txt"',
    mcpServers: {},
    timeoutSec: 1,
  });
}

/** The `codex exec` invocation from one exec. */
async function captureRunCommand(): Promise<string> {
  let runCommand = '';
  await runExec((cmd) => {
    if (cmd.includes(' exec ')) runCommand = cmd;
    return ok;
  });
  return runCommand;
}

describe('codexRunner.exec', () => {
  it('sends the task alone on stdin', async () => {
    // Codex has no system-prompt flag, so anything else here would land on the
    // user prompt. Nothing is prepended.
    const command = await captureRunCommand();
    expect(command.startsWith('cat "$HOME/.eval/user-prompt.txt" |')).toBe(
      true
    );
    expect(command).not.toContain('system-prompt');
  });

  const unauthorized = 'unexpected status 401 Unauthorized: invalid API key';
  const startup = [
    { type: 'thread.started', thread_id: 't' },
    {
      type: 'item.completed',
      item: { type: 'error', message: 'Model metadata not found' },
    },
    { type: 'turn.started' },
    { type: 'error', message: `Reconnecting... 1/5 (${unauthorized})` },
  ];
  const failed = (message: string) => ({
    type: 'turn.failed',
    error: { message },
  });
  const execStream = (records: object[]) => {
    const stdout = records.map((record) => JSON.stringify(record)).join('\n');
    return runExec(() => ({ ...ok, stdout }));
  };

  it('throws the provider message on a 401 before any agent output', async () => {
    await expect(
      execStream([...startup, failed(unauthorized)])
    ).rejects.toThrow(`Codex could not authenticate: ${unauthorized}`);
  });

  it.each([
    [
      'a 401 after the agent ran a command',
      [
        ...startup,
        { type: 'item.started', item: { type: 'command_execution' } },
        failed(unauthorized),
      ],
    ],
    ['another startup error', [...startup, failed('stream disconnected')]],
    ['a completed turn', [...startup, { type: 'turn.completed' }]],
  ])('returns the transcript for %s', async (_, records) => {
    await expect(execStream(records)).resolves.toHaveProperty('raw');
  });
});

describe('codexRunner.extractUsage', () => {
  const extract = codexRunner.extractUsage!;

  it('maps turn.completed usage straight across', () => {
    const raw = [
      JSON.stringify({ type: 'thread.started', thread_id: 't1' }),
      JSON.stringify({
        type: 'turn.completed',
        usage: {
          input_tokens: 100,
          cached_input_tokens: 30,
          cache_write_input_tokens: 20,
          output_tokens: 25,
        },
      }),
    ].join('\n');
    expect(extract(raw, 'gpt-5.6')).toEqual([
      {
        model: 'gpt-5.6',
        inputTokens: 100,
        cacheReadInputTokens: 30,
        cacheWriteInputTokens: 20,
        outputTokens: 25,
      },
    ]);
  });

  it('sums usage across multiple turns', () => {
    const raw = [
      JSON.stringify({
        type: 'turn.completed',
        usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 25 },
      }),
      JSON.stringify({
        type: 'turn.completed',
        usage: { input_tokens: 50, cached_input_tokens: 10, output_tokens: 5 },
      }),
    ].join('\n');
    expect(extract(raw, 'gpt-5.6')).toEqual([
      {
        model: 'gpt-5.6',
        inputTokens: 150,
        cacheReadInputTokens: 10,
        cacheWriteInputTokens: 0,
        outputTokens: 30,
      },
    ]);
  });

  it('returns undefined without usage', () => {
    expect(extract(undefined, 'gpt-5.6')).toBeUndefined();
    expect(extract('not json\n', 'gpt-5.6')).toBeUndefined();
    expect(
      extract(JSON.stringify({ type: 'turn.completed' }), 'gpt-5.6')
    ).toBeUndefined();
  });
});

describe('countModelResponses', () => {
  it('counts token_count events in a session rollout', () => {
    const rollout = [
      JSON.stringify({ type: 'session_meta', payload: {} }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'token_count' } }),
      JSON.stringify({ type: 'response_item', payload: { type: 'reasoning' } }),
      JSON.stringify({
        type: 'response_item',
        payload: { type: 'custom_tool_call' },
      }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'token_count' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } }),
    ].join('\n');
    expect(countModelResponses(rollout)).toBe(2);
    expect(countModelResponses('')).toBeUndefined();
  });
});
