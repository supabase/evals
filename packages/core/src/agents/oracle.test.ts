import { describe, expect, it } from 'vitest';
import type { CommandResult } from '../index.js';
import { ORACLE_SCRIPT_PATH, oracleAgent } from './oracle.js';

describe('oracleAgent', () => {
  it('runs ORACLE.sh with the arm, as one shell call, and reports ORACLE.answer', async () => {
    const commands: Array<{ command: string; timeoutMs?: number }> = [];
    const result = (stdout: string, exitCode = 0): CommandResult => ({
      ok: exitCode === 0,
      exitCode,
      stdout,
      stderr: '',
    });
    const run = await oracleAgent().run({
      systemPrompt: '',
      userPrompt: 'the task',
      timeoutSec: 30,
      arm: { id: 'a2' },
      sandbox: {
        workspace: '/w',
        exec: async (command, options) => {
          commands.push({ command, timeoutMs: options?.timeoutMs });
          return command.includes(ORACLE_SCRIPT_PATH)
            ? result('migrated', 3)
            : result('Done, the migration exists.\n');
        },
        readFile: async () => '',
        copyToHost: async () => {},
      },
    });

    expect(commands[0]).toEqual({
      command: `ARM='a2' bash ${ORACLE_SCRIPT_PATH}`,
      timeoutMs: 30_000,
    });
    expect(run.exitCode).toBe(3);
    expect(run.agentReport).toBe('Done, the migration exists.');
    expect(run.toolCalls).toHaveLength(1);
    expect(run.toolCalls[0]).toMatchObject({
      name: 'shell',
      command: `ARM='a2' bash ${ORACLE_SCRIPT_PATH}`,
    });
  });

  it('refuses a system prompt and needs a sandbox', async () => {
    await expect(
      oracleAgent().run({ systemPrompt: '', userPrompt: '', timeoutSec: 1 })
    ).rejects.toThrow(/needs a sandbox/);
  });
});
