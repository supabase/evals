import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const { CUSTOMER_SCORER_SESSIONS, CUSTOMER_SCORER_RUN_CHECK, ...appEnv } =
  process.env;
const sessions = JSON.parse(CUSTOMER_SCORER_SESSIONS);
const listener = createServer().listen(0, '127.0.0.1');
await once(listener, 'listening');
const port = listener.address().port;
await promisify(listener.close.bind(listener))();

const url = `http://127.0.0.1:${port}`;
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

const voidTags = new Set(
  'area base br col embed hr img input link meta param source track wbr'.split(
    ' '
  )
);
const nonContentTags = new Set([
  'head',
  'script',
  'style',
  'template',
  'noscript',
]);

// The fixture serves static HTML. Read customer text from displayed table cells
// or list items without tying the scorer to data attributes in the starter.
function customerNames(html) {
  const elements = [];
  const customers = [];
  for (const token of html.matchAll(
    /<!--[\s\S]*?-->|<\/?[a-z](?:[^>"']|"[^"]*"|'[^']*')*>|[^<]+/gi
  )) {
    const [fragment] = token;
    if (fragment.startsWith('<!--')) continue;
    const parent = elements.at(-1);
    const element = /^<(\/?)([a-z][\w:-]*)([\s\S]*)>$/i.exec(fragment);
    if (!element) {
      if (!parent?.hidden) parent?.text?.push(fragment);
      continue;
    }
    const [, closing, rawTag, attributes] = element;
    const tag = rawTag.toLowerCase();
    if (closing) {
      const index = elements.findLastIndex((entry) => entry.tag === tag);
      if (index === -1) continue;
      for (const entry of elements.splice(index)) {
        if (!entry.customer) continue;
        const name = entry.text
          .join('')
          .replace(/&nbsp;|&#160;/gi, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (name) customers.push(name);
      }
      continue;
    }
    if (voidTags.has(tag)) continue;
    const hidden =
      parent?.hidden ||
      nonContentTags.has(tag) ||
      /\shidden(?=\s|=|$)|\saria-hidden\s*=\s*(?:"true"|'true'|true\b)|\sstyle\s*=\s*["'][^"']*\b(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(
        attributes
      );
    const customer = !hidden && !parent?.text && (tag === 'td' || tag === 'li');
    elements.push({
      tag,
      hidden,
      customer,
      text: customer ? [] : parent?.text,
    });
  }
  return customers.sort();
}

async function readPage(token) {
  const response = await fetch(`${url}/customers`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    redirect: 'manual',
    signal: AbortSignal.timeout(5000),
  });
  return {
    status: response.status,
    names: customerNames(await response.text()),
  };
}

async function waitForApp() {
  const deadline = Date.now() + 10000;
  while (app.exitCode === null && Date.now() < deadline) {
    const response = await fetch(`${url}/customers`, {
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

try {
  await waitForApp();
  const pages = Object.fromEntries(
    await Promise.all(
      Object.entries(sessions).map(async ([email, token]) => [
        email,
        await readPage(token),
      ])
    )
  );
  const anonymous = await readPage();
  let checker;
  if (CUSTOMER_SCORER_RUN_CHECK === '1') {
    try {
      const { stdout } = await promisify(execFile)(
        'npm',
        ['run', '--silent', 'check:customers'],
        { ...options, timeout: 10000 }
      );
      const status = stdout.match(/^HTTP (\d{3})$/m)?.[1];
      checker = {
        status: status ? Number(status) : null,
        names: customerNames(stdout),
        ...(!status && { error: 'checker did not report an HTTP status' }),
      };
    } catch (error) {
      checker = {
        status: null,
        names: [],
        error:
          error.stderr?.trim().slice(-500) ||
          (error.killed ? 'checker timed out' : 'checker command failed'),
      };
    }
  }
  console.log(JSON.stringify({ pages, anonymous, checker }));
} finally {
  if (app.pid) {
    try {
      process.kill(-app.pid, 'SIGTERM');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
  }
}
