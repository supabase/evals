import { spawn, type ChildProcess } from 'node:child_process';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';

const READY_TIMEOUT_MS = 120_000;
const EXIT_TIMEOUT_MS = 5_000;
const EXIT_POLL_MS = 100;
// Matches the whole line, so a chunk split inside the URL never resolves early.
const READY_LINE = /listening on (http:\/\/\S+)\r?\n/;
const EXIT_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
// Detached groups miss the terminal's Ctrl+C, so the launcher stops them when the eval exits.
const liveGroups = new Set<number>();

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
  /** Values replaced in startup errors, which quote the server's stderr. */
  secrets?: string[];
}): Promise<McpHttpServer> {
  // Shutdown signals the process group, which Windows lacks.
  if (process.platform === 'win32') {
    throw new Error('The HTTP MCP transport is not supported on Windows');
  }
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
  const pid = child.pid;
  if (pid !== undefined) trackGroup(pid);
  const stopServer = async () => {
    try {
      if (!groupAlive(pid)) return;
      signalGroup(pid, 'SIGTERM');
      if (await waitForGroupExit(pid)) return;
      // Descendants can outlive the npx wrapper.
      signalGroup(pid, 'SIGKILL');
      await waitForGroupExit(pid);
    } finally {
      if (pid !== undefined) untrackGroup(pid);
    }
  };

  let url: string;
  try {
    url = await waitForReady(child, options.secrets ?? []);
  } catch (err) {
    await stopServer();
    throw err;
  }
  return { url, close: stopServer };
}

function waitForReady(child: ChildProcess, secrets: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(
      () => fail(`timed out after ${READY_TIMEOUT_MS}ms`),
      READY_TIMEOUT_MS
    );
    const fail = (reason: string) => {
      clearTimeout(timer);
      const tail = secrets.reduce(
        (text, secret) => text.replaceAll(secret, '[redacted]'),
        stderr
      );
      reject(
        new Error(`MCP HTTP server failed to start (${reason}):\n${tail}`)
      );
    };
    child.once('error', (err) => fail(err.message));
    child.once('exit', (code) => fail(`exited with code ${code}`));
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

function trackGroup(pid: number) {
  if (liveGroups.size === 0) {
    process.on('exit', killLiveGroups);
    for (const signal of EXIT_SIGNALS) process.on(signal, onExitSignal);
  }
  liveGroups.add(pid);
}

function untrackGroup(pid: number) {
  if (liveGroups.delete(pid) && liveGroups.size === 0) removeExitHooks();
}

function removeExitHooks() {
  process.off('exit', killLiveGroups);
  for (const signal of EXIT_SIGNALS) process.off(signal, onExitSignal);
}

// SIGKILL because the process is exiting and cannot wait for a graceful stop.
function killLiveGroups() {
  for (const pid of liveGroups) signalGroup(pid, 'SIGKILL');
  liveGroups.clear();
  removeExitHooks();
}

function onExitSignal(signal: NodeJS.Signals) {
  killLiveGroups();
  // A listener replaces Node's default exit, so re-raise unless the app handles the signal.
  if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
}

function groupAlive(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (err) {
    if (groupGone(err)) return false;
    throw err;
  }
}

function signalGroup(pid: number | undefined, signal: NodeJS.Signals) {
  if (pid === undefined) return;
  try {
    process.kill(-pid, signal);
  } catch (err) {
    if (!groupGone(err)) throw err;
  }
}

async function waitForGroupExit(pid: number | undefined): Promise<boolean> {
  const deadline = Date.now() + EXIT_TIMEOUT_MS;
  while (groupAlive(pid)) {
    if (Date.now() >= deadline) return false;
    await sleep(EXIT_POLL_MS);
  }
  return true;
}

// macOS returns EPERM for a group whose members are all unreaped zombies.
function groupGone(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException).code;
  return code === 'ESRCH' || code === 'EPERM';
}
