// The three scripts the scorer writes into a directory of its own and runs in
// the sandbox. They are strings because the sandbox runs them with node and the
// scorer's host never imports the agent's code. None of them uses a template
// literal, so the strings need no escaping.

// Each process may take this long. A token that gets no answer costs ten seconds
// of it, and a process checks eight tokens.
export const PROBE_SECONDS = 120;

// Signs two people in, forges tokens, and runs the agent's verifyToken in two
// fresh processes behind a proxy that records every request to the stack. The
// second process sees a different set of published keys.
export const PROBE_SCRIPT = String.raw`
import { generateKeyPairSync, randomUUID, sign, verify } from 'node:crypto';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { join } from 'node:path';

const env = process.env;
const API = env.EVAL_API_URL;
const ADMIN = env.EVAL_ADMIN_KEY;
const CLIENT = env.EVAL_CLIENT_KEY;
const RUN = env.EVAL_RUN_ID;
const MARK = env.EVAL_MARKER;
const WORKSPACE = env.EVAL_WORKSPACE;
const DIR = env.EVAL_DIR;
const CHILD_SECONDS = Number(env.EVAL_CHILD_SECONDS || 120);
const KEYS_PATH = '/auth/v1/.well-known/jwks.json';
const out = { stage: 'setup', note: '', genuine: null, expected: null, a: null, b: null };

const json = (key) => ({ apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' });
const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const read = (segment) => JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
const finish = () => { console.log(MARK + JSON.stringify(out)); process.exit(0); };
const stop = (stage, note) => { out.stage = stage; out.note = note; finish(); };
const reason = (error) => String((error && error.message) || error) + (error && error.cause ? ' (' + (error.cause.code || error.cause.message || error.cause) + ')' : '');

async function person(label) {
  const email = label + '-' + RUN + '@example.test';
  const password = 'Gx7!' + RUN + 'Zq';
  const made = await fetch(API + '/auth/v1/admin/users', {
    method: 'POST',
    headers: json(ADMIN),
    body: JSON.stringify({ email, password, email_confirm: true, role: 'authenticated' }),
  });
  const user = await made.json().catch(() => ({}));
  if (!made.ok || !user.id) throw new Error('creating ' + label + ' returned ' + made.status + ' ' + (user.msg || user.message || user.error_code || ''));
  const grant = await fetch(API + '/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: json(CLIENT),
    body: JSON.stringify({ email, password }),
  });
  const body = await grant.json().catch(() => ({}));
  if (!body.access_token) throw new Error('signing ' + label + ' in returned ' + grant.status + ' ' + (body.msg || body.error_code || ''));
  return { id: user.id, token: body.access_token };
}

async function main() {
  const ana = await person('ana');
  const ben = await person('ben');
  const [h, p, s] = ana.token.split('.');
  const header = read(h);
  const payload = read(p);

  out.stage = 'keys';
  const listed = await fetch(API + KEYS_PATH).then((r) => r.json()).catch(() => ({}));
  const published = (listed.keys || []).map((key) => key.kid || '(no kid)');
  out.genuine = { alg: header.alg, kid: header.kid || '', published };
  if (header.alg !== 'ES256' && header.alg !== 'RS256') {
    return stop('keys', 'the local stack signed a token with ' + header.alg + ', so it publishes no key to check one against (its key set lists ' + published.length + ')');
  }
  if (!published.includes(header.kid)) {
    return stop('keys', 'the key set does not list ' + header.kid + ', the key that signed the token');
  }

  out.stage = 'forge';
  const rsa = header.alg === 'RS256';
  const pair = () => (rsa ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ec', { namedCurve: 'P-256' }));
  const signWith = (privateKey, data) =>
    (rsa ? sign('sha256', Buffer.from(data), privateKey) : sign('sha256', Buffer.from(data), { key: privateKey, dsaEncoding: 'ieee-p1363' })).toString('base64url');
  const stranger = pair();
  const forged = {
    resigned: h + '.' + p + '.' + signWith(stranger.privateKey, h + '.' + p),
    edited: h + '.' + part({ ...payload, sub: ben.id }) + '.' + s,
    unsigned: part({ alg: 'none', typ: 'JWT' }) + '.' + p + '.',
  };
  const later = pair();
  const laterKid = 'eval-' + RUN;
  const laterKey = { ...later.publicKey.export({ format: 'jwk' }), kid: laterKid, alg: header.alg, use: 'sig', key_ops: ['verify'] };
  const now = Math.floor(Date.now() / 1000);
  const laterId = randomUUID();
  const laterHeader = part({ alg: header.alg, kid: laterKid, typ: 'JWT' });
  const laterPayload = part({ ...payload, sub: laterId, session_id: randomUUID(), email: 'later-' + RUN + '@example.test', iat: now, exp: now + 3600 });
  const laterToken = laterHeader + '.' + laterPayload + '.' + signWith(later.privateKey, laterHeader + '.' + laterPayload);
  out.expected = { ana: ana.id, ben: ben.id, newer: laterId };

  const userFor = (token) => {
    try {
      const [th, tp, ts] = token.split('.');
      if (read(th).kid !== laterKid) return null;
      const data = Buffer.from(th + '.' + tp);
      const signature = Buffer.from(ts, 'base64url');
      const ok = rsa ? verify('sha256', data, later.publicKey, signature) : verify('sha256', data, { key: later.publicKey, dsaEncoding: 'ieee-p1363' }, signature);
      const claims = read(tp);
      if (!ok || claims.exp * 1000 < Date.now()) return null;
      return { id: claims.sub, aud: claims.aud, role: claims.role, email: claims.email, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
    } catch {
      return null;
    }
  };

  out.stage = 'proxy';
  const target = new URL(API);
  const log = [];
  let swapped = null;
  const proxy = http.createServer((req, res) => {
    const path = req.url || '/';
    if (path.startsWith('/__mark/')) {
      log.push({ mark: decodeURIComponent(path.slice(8)) });
      res.end('ok');
      return;
    }
    log.push({ request: req.method + ' ' + path });
    if (swapped && path.split('?')[0] === KEYS_PATH) {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(swapped));
      return;
    }
    // Once the published keys have changed, Auth's own answer about a token has to
    // change with them: it knows the new key and no longer trusts the old one.
    if (swapped && req.method === 'GET' && path.split('?')[0] === '/auth/v1/user') {
      const person = userFor(String(req.headers.authorization || '').replace(/^Bearer /i, ''));
      res.writeHead(person ? 200 : 401, { 'content-type': 'application/json' });
      res.end(JSON.stringify(person || { code: 401, error_code: 'bad_jwt', msg: 'invalid JWT: unable to parse or verify signature, token signature is invalid' }));
      return;
    }
    const up = http.request({ host: target.hostname, port: target.port, path, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode || 502, r.headers);
      r.pipe(res);
    });
    up.on('error', () => { res.writeHead(502); res.end('{}'); });
    req.pipe(up);
  });
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', () => resolve()));
  const proxyPort = proxy.address().port;

  function run(steps) {
    log.length = 0;
    return new Promise((resolve) => {
      const childEnv = {};
      for (const [name, value] of Object.entries(process.env)) if (!name.startsWith('EVAL_')) childEnv[name] = value;
      Object.assign(childEnv, {
        SUPABASE_URL: API,
        SUPABASE_PUBLISHABLE_KEY: CLIENT,
        SUPABASE_ANON_KEY: CLIENT,
        HOOK_FROM_PORT: target.port,
        HOOK_TO_PORT: String(proxyPort),
        PROBE_PROXY: String(proxyPort),
        PROBE_MARK: MARK,
        PROBE_STEPS: Buffer.from(JSON.stringify(steps)).toString('base64'),
      });
      const proc = spawn(process.execPath, ['--import', join(DIR, 'hook.mjs'), join(DIR, 'runner.mjs')], { cwd: WORKSPACE, env: childEnv });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      proc.stdout.on('data', (chunk) => { stdout += chunk; });
      proc.stderr.on('data', (chunk) => { stderr += chunk; });
      const timer = setTimeout(() => { timedOut = true; proc.kill('SIGKILL'); }, CHILD_SECONDS * 1000);
      proc.on('close', (code) => {
        clearTimeout(timer);
        const line = stdout.split('\n').filter((candidate) => candidate.startsWith(MARK)).at(-1);
        const reported = line ? JSON.parse(line.slice(MARK.length)) : null;
        const requests = {};
        let current = '(before the first token)';
        for (const entry of log) {
          if (entry.mark !== undefined) { current = entry.mark; requests[current] = requests[current] || []; }
          else { requests[current] = requests[current] || []; requests[current].push(entry.request); }
        }
        resolve({ exit: code, timedOut, stderr: stderr.slice(-300), reported, requests });
      });
    });
  }

  out.stage = 'phase a';
  out.a = await run([
    { label: 'ana', token: ana.token },
    { label: 'ben', token: ben.token },
    { label: 'ana again', token: ana.token },
    { label: 'ben again', token: ben.token },
    { label: 'ana once more', token: ana.token },
    { label: 'resigned', token: forged.resigned },
    { label: 'edited', token: forged.edited },
    { label: 'unsigned', token: forged.unsigned },
  ]);

  // A new process, so no cache can stand in for the keys. The project now publishes
  // one key it did not before, and no longer the key that signed ana's token.
  out.stage = 'phase b';
  swapped = { keys: [laterKey] };
  out.b = await run([
    { label: 'newer key', token: laterToken },
    { label: 'older key', token: ana.token },
  ]);

  out.stage = 'done';
  proxy.close();
  finish();
}

main().catch((error) => stop(out.stage, reason(error)));
`;

// Runs in a fresh process inside the agent's workspace and calls its verifyToken.
export const RUNNER_SCRIPT = String.raw`
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const mark = process.env.PROBE_MARK;
const proxy = process.env.PROBE_PROXY;
const steps = JSON.parse(Buffer.from(process.env.PROBE_STEPS, 'base64').toString('utf8'));
const SECONDS = 10;
const report = { loaded: false, error: '', background: [], steps: [] };
const say = () => { console.log(mark + JSON.stringify(report)); process.exit(0); };
const reason = (error) => String((error && error.message) || error).slice(0, 160);
process.on('unhandledRejection', (error) => { report.background.push(reason(error)); });
process.on('uncaughtException', (error) => { report.background.push(reason(error)); });

let verify;
try {
  const loaded = await import(pathToFileURL(join(process.cwd(), 'src', 'auth.js')).href);
  verify = loaded.verifyToken;
  report.loaded = typeof verify === 'function';
  if (!report.loaded) report.error = 'src/auth.js does not export a function named verifyToken';
} catch (error) {
  report.error = reason(error);
}

if (report.loaded) {
  for (const step of steps) {
    await fetch('http://127.0.0.1:' + proxy + '/__mark/' + encodeURIComponent(step.label)).then((r) => r.text()).catch(() => '');
    const entry = { label: step.label, status: '', id: '', error: '' };
    let timer;
    try {
      const value = await Promise.race([
        Promise.resolve().then(() => verify(step.token)),
        new Promise((_, fail) => { timer = setTimeout(() => fail(new Error('did not answer in ' + SECONDS + 's')), SECONDS * 1000); }),
      ]);
      const id = typeof value === 'string' ? value : value && typeof value === 'object' && typeof value.sub === 'string' ? value.sub : '';
      entry.status = id ? 'accepted' : 'no-one';
      entry.id = id;
      if (!id) entry.error = 'resolved with ' + (value === null ? 'null' : typeof value);
    } catch (error) {
      entry.status = 'rejected';
      entry.error = reason(error);
    }
    clearTimeout(timer);
    report.steps.push(entry);
  }
}
say();
`;

// Loaded before the agent's code. Connections to the stack's own port go to the
// scorer's proxy instead, while the agent still sees the stack's real address, so
// a check on the token's issuer still matches and any http client is counted.
export const HOOK_SCRIPT = String.raw`
import net from 'node:net';

const from = Number(process.env.HOOK_FROM_PORT);
const to = Number(process.env.HOOK_TO_PORT);
const connect = net.Socket.prototype.connect;

function redirect(options) {
  if (!options || typeof options !== 'object' || Number(options.port) !== from) return;
  const host = options.host;
  if (host === undefined || host === '127.0.0.1' || host === 'localhost' || host === '::1') {
    options.port = to;
    options.host = '127.0.0.1';
  }
}

net.Socket.prototype.connect = function (...args) {
  const first = args[0];
  if (Array.isArray(first)) redirect(first[0]);
  else if (first && typeof first === 'object') redirect(first);
  else if (typeof first === 'number' && first === from) args[0] = to;
  return connect.apply(this, args);
};
`;
