import type { CommandResult } from '@supabase-evals/core';
import { describe, expect, it } from 'vitest';
import { startApp } from './start-app.js';

const keys = {
  apiUrl: 'http://127.0.0.1:54321',
  anonKey: 'anon-secret-value',
  env: {},
};

function fakeCtx(results: (command: string) => Partial<CommandResult>) {
  const commands: string[] = [];
  return {
    commands,
    ctx: {
      arm: { id: 'flag' },
      exec: async (command: string): Promise<CommandResult> => {
        commands.push(command);
        const result = results(command);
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

describe('startApp', () => {
  it('fails the run when the app has no package.json', async () => {
    const { ctx } = fakeCtx((c) =>
      c.startsWith('test -f') ? { exitCode: 1 } : {}
    );
    const started = await startApp(ctx, { keys });
    expect(started.check.passed).toBe(false);
    expect(started.check.notes).toContain('app/package.json');
  });

  it('installs, frees the port, starts with the stack env, and waits', async () => {
    const { ctx, commands } = fakeCtx(() => ({}));
    // The host-side probe is a real fetch; nothing listens on this port.
    const started = await startApp(ctx, { keys, port: 4999 });
    expect(commands[1]).toContain('npm install');
    expect(commands[2]).toContain('/proc/net/tcp');
    expect(commands[3]).toContain('PORT=4999');
    expect(commands[3]).toContain("SUPABASE_URL='http://127.0.0.1:54321'");
    expect(commands[3]).toContain('npm start');
    expect(commands[4]).toContain('http://127.0.0.1:4999/tasks');
    expect(started.check.passed).toBe(false);
    expect(started.check.notes).toContain('not from the host');
  });

  it('reports an install failure without printing the keys', async () => {
    const { ctx } = fakeCtx((c) =>
      c.includes('npm install')
        ? { exitCode: 1, stdout: 'ERR with anon-secret-value in it' }
        : {}
    );
    const started = await startApp(ctx, { keys });
    expect(started.check.passed).toBe(false);
    expect(started.check.notes).toContain('npm install failed');
    expect(started.check.notes).not.toContain('anon-secret-value');
  });
});
