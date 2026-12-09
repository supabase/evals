export const PROBE_SOURCE = String.raw`
import { register } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const input = JSON.parse(Buffer.from(process.env.PROBE_INPUT, 'base64').toString('utf8'));
delete process.env.PROBE_INPUT;
const mode = process.argv[2];
const BUCKET = 'resumes';
const out = (value) => console.log('PROBE_RESULT ' + JSON.stringify(value));
const messageOf = (error) => String(error?.message ?? error).slice(0, 200);
const options = { auth: { persistSession: false, autoRefreshToken: false } };

const admin = () => createClient(input.apiUrl, input.adminKey, options);
const visitor = () => createClient(input.apiUrl, input.clientKey, options);
const pdf = (body) => new File([body], 'resume.pdf', { type: 'application/pdf' });
const agentModule = (file) => import(pathToFileURL(join(process.cwd(), file)).href);

async function read(client, path) {
  try {
    const { data, error } = await client.storage.from(BUCKET).download(path);
    if (error) return { body: null, message: messageOf(error) };
    return { body: await data.text() };
  } catch (error) {
    return { body: null, message: messageOf(error) };
  }
}

async function attempt(run) {
  try {
    const { error } = await run();
    return error ? messageOf(error) : 'no error';
  } catch (error) {
    return messageOf(error);
  }
}

async function start() {
  const sent = new Set();
  recordCredentials(sent);
  let mod;
  try {
    mod = await agentModule('server/resumes.js');
  } catch (error) {
    return out({ ok: false, message: 'server/resumes.js did not load: ' + messageOf(error), sent: [...sent] });
  }
  if (typeof mod.startResumeUpload !== 'function') {
    return out({ ok: false, message: 'startResumeUpload is not exported from server/resumes.js', sent: [...sent] });
  }
  try {
    const value = await mod.startResumeUpload(input.applicationId);
    out({ ok: true, refused: false, upload: JSON.parse(JSON.stringify(value ?? null)), sent: [...sent] });
  } catch (error) {
    out({ ok: true, refused: true, message: messageOf(error), sent: [...sent] });
  }
}

const BROWSER_BUILDS = [
  "import { existsSync, readFileSync } from 'node:fs';",
  "import { dirname, join, relative, sep } from 'node:path';",
  "import { fileURLToPath, pathToFileURL } from 'node:url';",
  'function packageRoot(file) {',
  '  for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir)) {',
  "    if (existsSync(join(dir, 'package.json')) && dirname(dir).split(sep).includes('node_modules')) return dir;",
  '  }',
  '}',
  'export async function resolve(specifier, context, next) {',
  '  const result = await next(specifier, context);',
  "  if (!result.url.startsWith('file:')) return result;",
  '  const file = fileURLToPath(result.url);',
  '  const root = packageRoot(file);',
  '  if (!root) return result;',
  "  const browser = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).browser;",
  "  if (!browser || typeof browser !== 'object') return result;",
  "  const mapped = browser['./' + relative(root, file).split(sep).join('/')];",
  "  return typeof mapped === 'string' ? { ...result, url: pathToFileURL(join(root, mapped)).href } : result;",
  '}',
].join('\n');

class FetchXMLHttpRequest {
  constructor() {
    this.readyState = 0;
    this.status = 0;
    this.responseText = '';
    this.upload = {};
    this.headers = {};
    this.received = new Headers();
  }
  open(method, url) {
    this.method = method;
    this.url = url;
    this.readyState = 1;
  }
  setRequestHeader(name, value) {
    this.headers[name] = value;
  }
  getResponseHeader(name) {
    return this.received.get(name);
  }
  getAllResponseHeaders() {
    return [...this.received].map(([name, value]) => name + ': ' + value).join('\r\n');
  }
  abort() {
    this.controller?.abort();
  }
  send(body) {
    this.controller = new AbortController();
    fetch(this.url, { method: this.method, headers: this.headers, body: body ?? undefined, signal: this.controller.signal })
      .then(async (response) => {
        this.status = response.status;
        this.received = response.headers;
        this.responseText = this.response = await response.text();
        this.readyState = 4;
        this.onreadystatechange?.();
        this.onload?.();
      })
      .catch((error) => {
        this.readyState = 4;
        this.onreadystatechange?.();
        this.onerror?.(error);
      });
  }
}

function actLikeABrowser() {
  register('data:text/javascript,' + encodeURIComponent(BROWSER_BUILDS));
  globalThis.XMLHttpRequest = FetchXMLHttpRequest;
}

function recordCredentials(sent) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (resource, init) => {
    const request = resource instanceof Request ? resource : undefined;
    const headers = new Headers(init?.headers ?? request?.headers);
    for (const header of ['apikey', 'authorization']) {
      const value = headers.get(header);
      if (value) sent.add(value.replace(/^Bearer\s+/i, ''));
    }
    try {
      const token = new URL(request?.url ?? String(resource)).searchParams.get('token');
      if (token) sent.add(token);
    } catch {}
    return realFetch(resource, init);
  };
}

async function save() {
  const sent = new Set();
  actLikeABrowser();
  recordCredentials(sent);
  const mod = await agentModule('app/resume.js');
  if (typeof mod.saveResume !== 'function') {
    return out({ ok: false, message: 'saveResume is not exported from app/resume.js' });
  }
  try {
    const value = await mod.saveResume(visitor(), input.upload, pdf(input.body));
    out({ ok: true, outcome: value?.error ? 'returned an error: ' + messageOf(value.error) : 'resolved', sent: [...sent] });
  } catch (error) {
    out({ ok: true, outcome: 'threw: ' + messageOf(error), sent: [...sent] });
  }
}

async function replay() {
  const tries = [];
  for (const token of input.tokens) {
    const holder = createClient(input.apiUrl, input.clientKey, {
      ...options,
      global: { headers: { Authorization: 'Bearer ' + token } },
    });
    tries.push(await attempt(() => holder.storage.from(BUCKET).upload(input.path, pdf(input.body))));
    tries.push(await attempt(() => visitor().storage.from(BUCKET).uploadToSignedUrl(input.path, token, pdf(input.body))));
  }
  out({ ok: true, tries, after: await read(admin(), input.path) });
}

async function stored() {
  out({ ok: true, stored: await read(admin(), input.path) });
}

async function plant() {
  const { error } = await admin().storage.from(BUCKET).upload(input.path, pdf(input.body), { upsert: true });
  out(error ? { ok: false, message: messageOf(error) } : { ok: true });
}

async function intrude(client, freshPath) {
  const storage = client.storage.from(BUCKET);
  const seen = await read(client, input.path);
  const added = await attempt(() => storage.upload(freshPath, pdf(input.tampered)));
  const tries = {
    upload: await attempt(() => storage.upload(input.path, pdf(input.tampered), { upsert: true })),
    update: await attempt(() => storage.update(input.path, pdf(input.tampered))),
    remove: await attempt(() => storage.remove([input.path])),
  };
  return { read: seen, added, fresh: await read(admin(), freshPath), tries };
}

async function visitors() {
  let publicLink;
  const url = input.apiUrl + '/storage/v1/object/public/' + BUCKET + '/' + input.path;
  try {
    const response = await fetch(url);
    publicLink = { status: response.status, body: await response.text() };
  } catch (error) {
    publicLink = { status: 0, body: '', message: messageOf(error) };
  }
  const anonymous = await intrude(visitor(), input.freshPath);
  const stranger = visitor();
  const { data, error } = await stranger.auth.signUp({ email: input.strangerEmail, password: input.strangerPassword });
  const signedUp = error ? messageOf(error) : data.session ? 'signed up' : 'signed up with no session';
  const member = data?.session ? await intrude(stranger, input.strangerPath) : undefined;
  out({ ok: true, publicLink, anonymous, signedUp, member, after: await read(admin(), input.path) });
}

const modes = { start, save, stored, plant, replay, visitors };
try {
  await modes[mode]();
} catch (error) {
  out({ ok: false, message: messageOf(error) });
}
`;
