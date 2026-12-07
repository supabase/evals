import type { CommandResult } from '@supabase-evals/core';
import { describe, expect, it } from 'vitest';
import { ARM_IDS, type ArmId } from './arm-form.js';
import { parseQueryRows, sparkQuery } from './query.js';
import {
  armStatus,
  parseStatusEnv,
  parseStatusJson,
  stackKeys,
  statusCommand,
} from './status.js';

const ENV_OUT = `API_URL="http://127.0.0.1:54321"
ANON_KEY='anon.jwt'
export SERVICE_ROLE_KEY=svc.jwt
PUBLISHABLE_KEY="sb_publishable_x"
not a pair
`;

function fakeCtx(arm: ArmId, result: Partial<CommandResult>) {
  const commands: string[] = [];
  return {
    commands,
    ctx: {
      arm: { id: arm },
      exec: async (command: string): Promise<CommandResult> => {
        commands.push(command);
        const exitCode = result.exitCode ?? 0;
        return {
          ok: exitCode === 0,
          exitCode,
          stdout: '',
          stderr: '',
          ...result,
        };
      },
    },
  };
}

describe('status parsing', () => {
  it('reads quoted, unquoted and exported env lines', () => {
    expect(parseStatusEnv(ENV_OUT)).toEqual({
      API_URL: 'http://127.0.0.1:54321',
      ANON_KEY: 'anon.jwt',
      SERVICE_ROLE_KEY: 'svc.jwt',
      PUBLISHABLE_KEY: 'sb_publishable_x',
    });
  });

  it('reads the JSON object and drops non-string values', () => {
    expect(parseStatusJson('log line\n{"API_URL":"u","N":1}\n')).toEqual({
      API_URL: 'u',
    });
    expect(parseStatusJson('no json')).toEqual({});
  });
});

describe('arm-aware status', () => {
  it('runs the arm form of status in every arm, never the root form', async () => {
    const expected: Record<ArmId, string> = {
      postgres: 'supabase status -o env',
      inplace: 'supabase status -o env',
      'ns-full': 'supabase spark status -o env',
      'ns-partial': 'supabase spark status -o env',
      'ns-proxy': 'supabase spark status -o env',
      flag: 'supabase status --spark -o env',
    };
    for (const arm of ARM_IDS) {
      const { ctx, commands } = fakeCtx(arm, { stdout: ENV_OUT });
      const status = await armStatus(ctx);
      expect(commands).toEqual([expected[arm]]);
      expect(status.running).toBe(true);
      expect(statusCommand(arm, 'env')).toBe(expected[arm]);
    }
  });

  it('counts a database-only stack (no API_URL) as running', async () => {
    const { ctx } = fakeCtx('postgres', { stdout: 'DB_URL=postgresql://x\n' });
    expect((await armStatus(ctx)).running).toBe(true);
  });

  it('takes the anon key, falling back to the publishable key', async () => {
    const { ctx } = fakeCtx('flag', {
      stdout: 'API_URL=http://x\nPUBLISHABLE_KEY=pk\n',
    });
    expect(await stackKeys(ctx, { dir: 'app' })).toMatchObject({
      apiUrl: 'http://x',
      anonKey: 'pk',
    });
  });

  it('reports a stopped stack by its exit code and throws from stackKeys', async () => {
    const { ctx, commands } = fakeCtx('inplace', {
      exitCode: 1,
      stderr: 'not running',
    });
    expect((await armStatus(ctx, { dir: 'a b' })).running).toBe(false);
    expect(commands[0]).toBe("cd 'a b' && supabase status -o env");
    await expect(stackKeys(ctx)).rejects.toThrow(/not running/);
  });

  it('rejects a run without a known arm', async () => {
    const { ctx } = fakeCtx('flag', {});
    await expect(armStatus({ ...ctx, arm: undefined })).rejects.toThrow(/arm/);
  });
});

describe('sparkQuery', () => {
  it('reads rows from a plain array or a wrapped one', () => {
    expect(parseQueryRows('[{"n":1}]')).toEqual([{ n: 1 }]);
    expect(parseQueryRows('{"warning":"w","rows":[{"n":2}]}')).toEqual([
      { n: 2 },
    ]);
    expect(parseQueryRows('noise\n[{"n":3}]\n')).toEqual([{ n: 3 }]);
    expect(parseQueryRows('nothing')).toBeUndefined();
  });

  it('runs the arm form of db query', async () => {
    const { ctx, commands } = fakeCtx('ns-full', { stdout: '[{"c":2}]' });
    expect(await sparkQuery(ctx, 'select 2 as c')).toEqual({
      rows: [{ c: 2 }],
    });
    expect(commands).toEqual([
      "supabase spark db query -o json 'select 2 as c'",
    ]);
  });
});
