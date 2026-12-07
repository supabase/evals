import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import { shellQuote } from '../../../cli/lib/shell.js';
import { type StackKeys, stackKeys } from '../status.js';

type StartContext = Pick<LocalStackEvalContext, 'exec' | 'arm'>;

export type StartAppOptions = {
  /** App folder in the workspace. Default `app`. */
  dir?: string;
  /** Default 4000, the port the prompts name. */
  port?: number;
  /** Default: read from the arm's `status -o env`. */
  keys?: StackKeys;
};

export type StartedApp = {
  appUrl: string;
  /** `passed: false` is a failed run: an app that does not install or start. */
  check: CheckResult;
};

// No fuser, lsof or ss in the sandbox image: find the listener through /proc.
export const FREE_PORT = `node -e '
const fs = require("fs");
const port = Number(process.argv[1]).toString(16).toUpperCase().padStart(4, "0");
const inodes = new Set();
for (const file of ["/proc/net/tcp", "/proc/net/tcp6"]) {
  let text = "";
  try { text = fs.readFileSync(file, "utf8"); } catch {}
  for (const line of text.split("\\n").slice(1)) {
    const f = line.trim().split(/\\s+/);
    if (f[3] === "0A" && f[1] && f[1].endsWith(":" + port)) inodes.add(f[9]);
  }
}
for (const pid of fs.readdirSync("/proc").filter((n) => /^[0-9]+$/.test(n))) {
  try {
    for (const fd of fs.readdirSync("/proc/" + pid + "/fd")) {
      const link = fs.readlinkSync("/proc/" + pid + "/fd/" + fd);
      const m = /^socket:\\[(\\d+)\\]$/.exec(link);
      if (m && inodes.has(m[1])) { try { process.kill(Number(pid), "SIGKILL"); } catch {} }
    }
  } catch {}
}
'`;

function redact(
  text: string,
  secrets: readonly (string | undefined)[]
): string {
  return secrets.reduce<string>(
    (out, secret) => (secret ? out.split(secret).join('<redacted>') : out),
    text
  );
}

/**
 * Starts the agent's app inside the sandbox, after the agent turn, with
 * `SUPABASE_URL` and `SUPABASE_ANON_KEY` from the arm's `status -o env`: frees
 * the port the agent may have left busy, runs `npm install`, then `npm start`
 * from the app folder, and waits for it to answer. Failing to install or start
 * is a failed run, so the result is a check the scorer must include.
 */
export async function startApp(
  ctx: StartContext,
  options: StartAppOptions = {}
): Promise<StartedApp> {
  const dir = options.dir ?? 'app';
  const port = options.port ?? 4000;
  const appUrl = `http://127.0.0.1:${port}`;
  const name = `the app in ${dir}/ installs and starts on port ${port}`;
  const fail = (notes: string): StartedApp => ({
    appUrl,
    check: { name, passed: false, notes },
  });

  const keys = options.keys ?? (await stackKeys(ctx));
  const secrets = [keys.anonKey, keys.serviceRoleKey];
  const inDir = (command: string) => `cd ${shellQuote(dir)} && ${command}`;

  const manifest = await ctx.exec(
    `test -f ${shellQuote(`${dir}/package.json`)}`
  );
  if (!manifest.ok) return fail(`${dir}/package.json does not exist`);

  const install = await ctx.exec(
    inDir(
      'npm install --no-audit --no-fund >/tmp/npm-install.log 2>&1 || { tail -n 20 /tmp/npm-install.log; exit 1; }'
    ),
    { timeoutMs: 300_000 }
  );
  if (!install.ok) {
    return fail(
      `npm install failed: ${redact(install.stdout || install.stderr, secrets).slice(-600)}`
    );
  }

  await ctx.exec(`${FREE_PORT} ${port}`);
  const env = [
    `PORT=${port}`,
    `SUPABASE_URL=${shellQuote(keys.apiUrl)}`,
    `SUPABASE_ANON_KEY=${shellQuote(keys.anonKey)}`,
  ].join(' ');
  await ctx.exec(
    inDir(`${env} nohup npm start >/tmp/app.log 2>&1 </dev/null &`)
  );
  const up = await ctx.exec(
    `for i in $(seq 1 30); do code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 ${appUrl}/tasks); [ "$code" != 000 ] && exit 0; sleep 1; done; tail -n 20 /tmp/app.log; exit 1`,
    { timeoutMs: 120_000 }
  );
  if (!up.ok) {
    return fail(
      `npm start did not answer on ${appUrl}: ${redact(up.stdout, secrets).slice(-600)}`
    );
  }

  // The sandbox shares the host's network, so the host-side suite reaches it too.
  try {
    await fetch(`${appUrl}/tasks`, { signal: AbortSignal.timeout(10_000) });
  } catch (error) {
    return fail(
      `the app answers in the sandbox but not from the host: ${String(error)}`
    );
  }
  return { appUrl, check: { name, passed: true } };
}
