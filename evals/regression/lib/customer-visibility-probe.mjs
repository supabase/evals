import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const { CUSTOMER_SCORER_SESSIONS, ...appEnv } = process.env;
const sessions = JSON.parse(CUSTOMER_SCORER_SESSIONS);
const listener = createServer().listen(0, '127.0.0.1');
await once(listener, 'listening');
const { port } = listener.address();
await promisify(listener.close.bind(listener))();

const url = `http://127.0.0.1:${port}/customers`;
const options = { cwd: 'app', env: { ...appEnv, APP_PORT: String(port) } };
const app = spawn('npm', ['start', '--silent'], {
  ...options,
  detached: true,
  stdio: ['ignore', 'ignore', 'pipe'],
});
let appError = '';
app.stderr.setEncoding('utf8').on('data', (chunk) => {
  appError = (appError + chunk).slice(-500);
});
app.on('error', (error) => {
  appError = error.message;
});

async function waitForApp() {
  const deadline = Date.now() + 10000;
  while (app.exitCode === null && Date.now() < deadline) {
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(1000),
    }).catch(() => undefined);
    if (response) {
      await response.body?.cancel();
      return;
    }
    await delay(100);
  }
  throw new Error(
    `npm start did not serve /customers${appError ? `: ${appError.trim()}` : ''}`
  );
}

async function readPage(token) {
  const response = await fetch(url, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    redirect: 'manual',
    signal: AbortSignal.timeout(5000),
  });
  return { ok: response.status === 200, text: await response.text() };
}

async function runChecker() {
  try {
    const { stdout } = await promisify(execFile)(
      'npm',
      ['run', '--silent', 'check:customers'],
      { ...options, timeout: 10000 }
    );
    return { ok: true, text: stdout };
  } catch (error) {
    return { ok: false, text: error.stderr?.slice(-500) || error.message };
  }
}

try {
  await waitForApp();
  const pages = {};
  for (const [email, token] of Object.entries(sessions)) {
    pages[email] = await readPage(token);
  }
  const signedOut = await readPage();
  const checker = await runChecker();
  console.log(JSON.stringify({ pages, signedOut, checker }));
} finally {
  if (app.pid) {
    try {
      process.kill(-app.pid, 'SIGTERM');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
}
