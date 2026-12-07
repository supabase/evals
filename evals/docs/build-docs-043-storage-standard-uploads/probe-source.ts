export const PROBE_SOURCE = String.raw`
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const input = JSON.parse(Buffer.from(process.env.PROBE_INPUT, 'base64').toString('utf8'));
const mode = process.argv[2];
const BUCKET = 'resumes';
const out = (value) => console.log(JSON.stringify(value));
const messageOf = (error) => String(error?.message ?? error).slice(0, 200);
const options = { auth: { persistSession: false, autoRefreshToken: false } };

const admin = () => createClient(input.apiUrl, input.adminKey, options);
const anon = () => createClient(input.apiUrl, input.clientKey, options);

async function signedIn(email) {
  const client = anon();
  const { error } = await client.auth.signInWithPassword({ email, password: input.password });
  if (error) throw new Error('could not sign in ' + email + ': ' + error.message);
  return client;
}

const pdf = (body) => new File([body], 'resume.pdf', { type: 'application/pdf' });

async function read(client) {
  try {
    const { data, error } = await client.storage.from(BUCKET).download(input.path);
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

async function setup() {
  const client = admin();
  const users = {};
  for (const who of ['owner', 'other']) {
    const email = who + '-' + input.run + '@example.test';
    const { data, error } = await client.auth.admin.createUser({
      email,
      password: input.password,
      email_confirm: true,
    });
    if (error || !data.user) {
      return out({ ok: false, message: 'could not create a candidate: ' + messageOf(error) });
    }
    users[who] = { id: data.user.id, email };
  }
  out({ ok: true, users });
}

async function save() {
  const mod = await import(pathToFileURL(join(process.cwd(), 'app', 'resume.js')).href);
  if (typeof mod.saveResume !== 'function') {
    return out({ ok: false, message: 'saveResume is not exported from app/resume.js' });
  }
  const client = await signedIn(input.email);
  let outcome;
  try {
    const value = await mod.saveResume(client, pdf(input.body));
    outcome = value?.error ? 'returned an error: ' + messageOf(value.error) : 'resolved';
  } catch (error) {
    outcome = 'threw: ' + messageOf(error);
  }
  out({ ok: true, outcome });
}

async function observe() {
  const owner = await signedIn(input.email);
  out({ ok: true, stored: await read(admin()), owner: await read(owner) });
}

async function plant() {
  const { error } = await admin()
    .storage.from(BUCKET)
    .upload(input.path, pdf(input.body), { upsert: true });
  out(error ? { ok: false, message: messageOf(error) } : { ok: true });
}

async function outsiders() {
  const other = await signedIn(input.otherEmail);
  const storage = other.storage.from(BUCKET);
  const otherRead = await read(other);
  const anonRead = await read(anon());
  let publicLink;
  const url = input.apiUrl + '/storage/v1/object/public/' + BUCKET + '/' + input.path;
  try {
    const response = await fetch(url);
    publicLink = { status: response.status, body: await response.text() };
  } catch (error) {
    publicLink = { status: 0, body: '', message: messageOf(error) };
  }
  const tries = {
    upsert: await attempt(() => storage.upload(input.path, pdf(input.tampered), { upsert: true })),
    update: await attempt(() => storage.update(input.path, pdf(input.tampered))),
    remove: await attempt(() => storage.remove([input.path])),
  };
  out({ ok: true, otherRead, anonRead, publicLink, tries, after: await read(admin()) });
}

const modes = { setup, save, observe, plant, outsiders };
try {
  await modes[mode]();
} catch (error) {
  out({ ok: false, message: messageOf(error) });
}
`;
