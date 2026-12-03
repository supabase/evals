import { spawn, type ChildProcess } from 'node:child_process';
import { tmpdir } from 'node:os';

const READY_TIMEOUT_MS = 120_000;
const EXIT_TIMEOUT_MS = 5_000;
const READY_LINE = /listening on (http:\/\/\S+)/;

export type McpHttpServer = {
  /** Loopback MCP endpoint; `rewriteLoopback` retargets it for sandboxes. */
  url: string;
  close(): Promise<void>;
};

/**
 * Runs `mcp-server-supabase --http` on the host, so sandboxed agents reach one
 * host-side server instead of spawning their own.
 */
export async function startMcpHttpServer(options: {
  command: string;
  args: string[];
  env?: Record<string, string>;
}): Promise<McpHttpServer> {
  // Own process group, so closing stops npx and its node child.
  const child = spawn(
    options.command,
    [...options.args, '--http', '--port', '0'],
    {
      // Inside the pnpm workspace, npx finds the package but not its bin.
      cwd: tmpdir(),
      env: { ...process.env, ...options.env },
      stdio: ['ignore', 'ignore', 'pipe'],
      detached: true,
    }
  );
  const exited = new Promise<void>((resolve) =>
    child.once('exit', () => resolve())
  );
  const stopServer = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    signalGroup(child.pid, 'SIGTERM');
    const timer = setTimeout(
      () => signalGroup(child.pid, 'SIGKILL'),
      EXIT_TIMEOUT_MS
    );
    await exited;
    clearTimeout(timer);
  };

  let url: string;
  try {
    url = await waitForReady(child, exited);
  } catch (err) {
    await stopServer();
    throw err;
  }
  return { url, close: stopServer };
}

function waitForReady(
  child: ChildProcess,
  exited: Promise<void>
): Promise<string> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(
      () => fail(`timed out after ${READY_TIMEOUT_MS}ms`),
      READY_TIMEOUT_MS
    );
    const fail = (reason: string) => {
      clearTimeout(timer);
      reject(
        new Error(`MCP HTTP server failed to start (${reason}):\n${stderr}`)
      );
    };
    child.once('error', (err) => fail(err.message));
    void exited.then(() => fail(`exited with code ${child.exitCode}`));
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      // Keep a bounded tail for errors; the listener also drains the pipe.
      stderr = (stderr + chunk).slice(-4096);
      const url = READY_LINE.exec(stderr)?.[1];
      if (url) {
        clearTimeout(timer);
        resolve(url);
      }
    });
  });
}

function signalGroup(pid: number | undefined, signal: NodeJS.Signals) {
  if (pid === undefined) return;
  try {
    process.kill(-pid, signal);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err;
  }
}
