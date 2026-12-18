import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startMcpHttpServer } from './mcp-http-server.js';

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

// `--` keeps the launcher's --http flags out of node's own options.
function fakeServer(script: string, env?: Record<string, string>) {
  return startMcpHttpServer({
    command: process.execPath,
    args: ['-e', script, '--'],
    env,
    secrets: ['sbp_secret'],
  });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(process.platform === 'win32')('startMcpHttpServer', () => {
  it('waits for the whole ready line', async () => {
    // A real child process, so the gap is what splits the line across pipe reads.
    const server = await fakeServer(`
      process.stderr.write('listening on http://127.0.0.1:12');
      setTimeout(() => process.stderr.write('34/mcp\\n'), 50);
      setInterval(() => {}, 1000);
    `);
    expect(server.url).toBe('http://127.0.0.1:1234/mcp');
    await server.close();
  });

  it('stops descendants that ignore SIGTERM', async () => {
    dir = mkdtempSync(join(tmpdir(), 'mcp-http-'));
    const pidFile = join(dir, 'pid');
    const server = await fakeServer(
      `
      const { spawn } = require('node:child_process');
      // The child reports in only after it ignores SIGTERM, so close needs SIGKILL.
      const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'pipe', 'ignore'] });
      child.stdout.once('data', () => {
        require('node:fs').writeFileSync(process.env.PID_FILE, String(child.pid));
        process.stderr.write('listening on http://127.0.0.1:1/mcp\\n');
      });
      setInterval(() => {}, 1000);
    `,
      { PID_FILE: pidFile }
    );
    const pid = Number(readFileSync(pidFile, 'utf8'));
    await server.close();
    // The orphaned child stays a zombie until init reaps it.
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 1000 });
  }, 15_000);

  it.each(['SIGINT', 'SIGTERM'] as const)(
    'stops the server when the eval gets %s',
    async (signal) => {
      dir = mkdtempSync(join(tmpdir(), 'mcp-http-'));
      const pidFile = join(dir, 'pid');
      const server = `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); process.stderr.write('listening on http://127.0.0.1:1/mcp\\n'); setInterval(() => {}, 1000);`;
      // Node strips the launcher's types itself, and it has no relative imports.
      const launcher = new URL('./mcp-http-server.ts', import.meta.url).href;
      // The eval process never closes the server, like a run cut short by Ctrl+C.
      const evalProcess = spawn(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { startMcpHttpServer } from ${JSON.stringify(launcher)};
          await startMcpHttpServer({ command: process.execPath, args: ['-e', ${JSON.stringify(server)}, '--'] });
          console.log('ready');
          setInterval(() => {}, 1000);`,
        ],
        { stdio: ['ignore', 'pipe', 'inherit'] }
      );
      await once(evalProcess.stdout, 'data');
      const pid = Number(readFileSync(pidFile, 'utf8'));
      expect(alive(pid)).toBe(true);

      evalProcess.kill(signal);
      const [, exitSignal] = await once(evalProcess, 'exit');
      // Re-raised, so the eval still exits the way the signal asked.
      expect(exitSignal).toBe(signal);
      await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 1000 });
    },
    15_000
  );

  it('redacts secrets from startup errors', async () => {
    await expect(
      fakeServer(`process.stderr.write('argv sbp_secret\\n'); process.exit(1);`)
    ).rejects.toThrow(/exited with code 1[\s\S]*argv \[redacted\]/);
  });
});
