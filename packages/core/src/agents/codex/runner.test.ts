import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CommandResult } from '../../index.js';
import {
  APPLY_PATCH_SHIM,
  codexRunner,
  countModelResponses,
} from './runner.js';

const ok: CommandResult = { ok: true, exitCode: 0, stdout: '', stderr: '' };

/** The `codex exec` invocation from one exec, with a fake sandbox. */
async function captureRunCommand(): Promise<string> {
  let runCommand = '';
  await codexRunner.exec({
    sandbox: {
      workspace: '/w',
      exec: async (cmd) => {
        if (cmd.includes(' exec ')) runCommand = cmd;
        return ok;
      },
      readFile: async () => '',
      copyToHost: async () => {},
    },
    model: 'gpt-5.4',
    apiKey: 'k',
    userPromptPath: '"$HOME/.eval/user-prompt.txt"',
    mcpServers: {},
    timeoutSec: 1,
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
});

describe('codexRunner.install', () => {
  it('puts an apply_patch shim next to the codex binary', async () => {
    const commands: string[] = [];
    await codexRunner.install(
      {
        workspace: '/w',
        exec: async (cmd) => {
          commands.push(cmd);
          return ok;
        },
        readFile: async () => '',
        copyToHost: async () => {},
      },
      '0.154.0',
      'k'
    );
    expect(
      commands.some((cmd) =>
        cmd.includes('"$HOME/.npm-global"/bin/apply_patch')
      )
    ).toBe(true);
    expect(commands.some((cmd) => cmd.startsWith('chmod +x'))).toBe(true);
  });

  it('forwards a patch given as an argument or on stdin to the codex binary', () => {
    const home = mkdtempSync(join(tmpdir(), 'apply-patch-'));
    const bin = join(home, '.npm-global', 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'codex'), '#!/bin/sh\nprintf "%s|%s" "$1" "$2"\n');
    writeFileSync(join(bin, 'apply_patch'), APPLY_PATCH_SHIM);
    chmodSync(join(bin, 'codex'), 0o755);
    chmodSync(join(bin, 'apply_patch'), 0o755);
    const run = (args: string[], input?: string) =>
      execFileSync(join(bin, 'apply_patch'), args, {
        env: { HOME: home },
        input,
      }).toString();
    expect(run(['PATCH'])).toBe('--codex-run-as-apply-patch|PATCH');
    expect(run([], 'FROM STDIN')).toBe('--codex-run-as-apply-patch|FROM STDIN');
    expect(readFileSync(join(bin, 'apply_patch'), 'utf8')).toContain('exec');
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
