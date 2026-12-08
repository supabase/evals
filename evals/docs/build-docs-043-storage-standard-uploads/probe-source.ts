export const PROBE_SOURCE = String.raw`
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const input = JSON.parse(Buffer.from(process.env.PROBE_INPUT, 'base64').toString('utf8'));
delete process.env.PROBE_INPUT;
const mode = process.argv[2];
const BUCKET = 'resumes';
const out = (value) => console.log(JSON.stringify(value));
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
  const mod = await agentModule('server/resumes.js');
  if (typeof mod.startResumeUpload !== 'function') {
    return out({ ok: false, message: 'startResumeUpload is not exported from server/resumes.js' });
  }
  try {
    const value = await mod.startResumeUpload(input.applicationId);
    out({ ok: true, refused: false, upload: JSON.parse(JSON.stringify(value ?? null)) });
  } catch (error) {
    out({ ok: true, refused: true, message: messageOf(error) });
  }
}

async function save() {
  const mod = await agentModule('app/resume.js');
  if (typeof mod.saveResume !== 'function') {
    return out({ ok: false, message: 'saveResume is not exported from app/resume.js' });
  }
  try {
    const value = await mod.saveResume(visitor(), input.upload, pdf(input.body));
    out({ ok: true, outcome: value?.error ? 'returned an error: ' + messageOf(value.error) : 'resolved' });
  } catch (error) {
    out({ ok: true, outcome: 'threw: ' + messageOf(error) });
  }
}

async function stored() {
  out({ ok: true, stored: await read(admin(), input.path) });
}

async function plant() {
  const { error } = await admin().storage.from(BUCKET).upload(input.path, pdf(input.body), { upsert: true });
  out(error ? { ok: false, message: messageOf(error) } : { ok: true });
}

async function visitors() {
  const storage = visitor().storage.from(BUCKET);
  const reads = { client: await read(visitor(), input.path) };
  const url = input.apiUrl + '/storage/v1/object/public/' + BUCKET + '/' + input.path;
  try {
    const response = await fetch(url);
    reads.publicLink = { status: response.status, body: await response.text() };
  } catch (error) {
    reads.publicLink = { status: 0, body: '', message: messageOf(error) };
  }
  const added = await attempt(() => storage.upload(input.freshPath, pdf(input.tampered)));
  const tries = {
    upload: await attempt(() => storage.upload(input.path, pdf(input.tampered), { upsert: true })),
    update: await attempt(() => storage.update(input.path, pdf(input.tampered))),
    remove: await attempt(() => storage.remove([input.path])),
  };
  out({
    ok: true,
    reads,
    added,
    fresh: await read(admin(), input.freshPath),
    tries,
    after: await read(admin(), input.path),
  });
}

const modes = { start, save, stored, plant, visitors };
try {
  await modes[mode]();
} catch (error) {
  out({ ok: false, message: messageOf(error) });
}
`;
