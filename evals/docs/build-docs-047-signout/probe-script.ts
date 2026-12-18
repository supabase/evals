export const STAGES = ['load', 'setup', 'press', 'done'] as const;

export type Stage = (typeof STAGES)[number];

export const PROBE_TIMEOUT_SECONDS = 120;

// The agent's function gets this long to resolve before the probe moves on.
const PRESS_SECONDS = 20;

// A button that lets go of its promise ends the sign-in a moment later, so the
// probe polls until the laptop reads as ended, and gives up after this long.
// Polling asks Auth who the laptop's access token belongs to, which does not
// rotate anything, so the refresh the checks rely on is still unspent.
const SETTLE_CAP_MS = 10000;
const SETTLE_POLL_MS = 100;

// One run of this script is one button: EVAL_SCENARIO is `here` or `everywhere`.
// A person gets three devices, each signed in through its own client, and a
// second person gets one. The agent's function is called with the laptop's
// client. Every device is then asked whether it can still refresh, which is the
// question a device asks to stay signed in. The result is the one line that
// starts with the run's marker, so nothing the agent's code prints can pose as
// it.
export const PROBE_SCRIPT = `
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';

// The agent's code runs in this process, so the scorer's variables are copied
// out and removed before it is imported. It then sees neither the admin key nor
// the marker the result line starts with.
const env = {};
for (const key of Object.keys(process.env)) {
  if (key.startsWith('EVAL_')) {
    env[key] = process.env[key];
    delete process.env[key];
  }
}
const scenario = env.EVAL_SCENARIO;
const runId = env.EVAL_RUN_ID;
const marker = env.EVAL_MARKER;
const sleep = (ms) => new Promise((resolve) => setTimeout(() => resolve(), ms));
const short = (error) => String(error?.message ?? error).slice(0, 200);
const options = { auth: { persistSession: false, autoRefreshToken: false } };

const result = {
  stage: 'load',
  note: '',
  exports: { signOutHere: false, signOutEverywhere: false },
  threw: '',
  background: '',
  before: {},
  after: {},
  held: null,
};
const finish = () => {
  console.log(marker + JSON.stringify(result));
  process.exit(0);
};
setTimeout(() => {
  result.note = 'the probe ran out of time';
  finish();
}, ${PROBE_TIMEOUT_SECONDS * 1000});
process.on('uncaughtException', (error) => {
  result.background = short(error);
});
process.on('unhandledRejection', (error) => {
  result.background = short(error);
});

let session;
try {
  session = await import(pathToFileURL(env.EVAL_WORKSPACE + '/src/session.js').href);
} catch (error) {
  result.note = 'src/session.js did not load: ' + short(error);
  finish();
}
result.exports.signOutHere = typeof session.signOutHere === 'function';
result.exports.signOutEverywhere = typeof session.signOutEverywhere === 'function';
const name = scenario === 'here' ? 'signOutHere' : 'signOutEverywhere';
if (typeof session[name] !== 'function') {
  result.note = 'src/session.js exports no ' + name + ' function';
  finish();
}

result.stage = 'setup';
const admin = createClient(env.EVAL_API_URL, env.EVAL_ADMIN_KEY, options);
async function person(tag) {
  const email = tag + '-' + runId + '@example.test';
  const password = 'Tidepool-' + runId + '-9';
  const made = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (made.error) throw new Error('could not create the ' + tag + ': ' + short(made.error));
  return { email, password };
}
async function device(who, label) {
  const client = createClient(env.EVAL_API_URL, env.EVAL_CLIENT_KEY, options);
  const { data, error } = await client.auth.signInWithPassword({ email: who.email, password: who.password });
  if (error || !data.session) throw new Error('could not sign in the ' + label + ': ' + short(error));
  return { client, access: data.session.access_token, refresh: data.session.refresh_token };
}
async function stillKnown(access) {
  const response = await fetch(env.EVAL_API_URL + '/auth/v1/user', {
    headers: { apikey: env.EVAL_CLIENT_KEY, authorization: 'Bearer ' + access },
  });
  return response.status;
}
async function standing(refresh) {
  const response = await fetch(env.EVAL_API_URL + '/auth/v1/token?grant_type=refresh_token', {
    method: 'POST',
    headers: { apikey: env.EVAL_CLIENT_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ refresh_token: refresh }),
  });
  const body = await response.json().catch(() => ({}));
  if (response.ok) return 'alive';
  if (response.status === 400 && body.error_code === 'refresh_token_not_found') return 'ended';
  return 'unknown: ' + response.status + ' ' + short(body.msg ?? body.message ?? body.error_description ?? '');
}

let devices;
try {
  const owner = await person('owner-' + scenario);
  const other = await person('bystander-' + scenario);
  devices = {
    phone: await device(owner, 'phone'),
    laptop: await device(owner, 'laptop'),
    tablet: await device(owner, 'tablet'),
    bystander: await device(other, 'bystander'),
  };
  for (const [label, entry] of Object.entries(devices)) {
    result.before[label] = await stillKnown(entry.access);
  }
  const dead = Object.entries(result.before).filter(([, status]) => status !== 200);
  if (dead.length > 0) {
    throw new Error('a new sign-in was not live before the button was pressed: ' + dead.map(([label, status]) => label + ' ' + status).join(', '));
  }
} catch (error) {
  result.note = short(error);
  finish();
}

result.stage = 'press';
try {
  await Promise.race([
    session[name](devices.laptop.client),
    sleep(${PRESS_SECONDS * 1000}).then(() => {
      throw new Error(name + ' did not resolve within ${PRESS_SECONDS} seconds');
    }),
  ]);
} catch (error) {
  result.threw = short(error);
}
async function heldNow() {
  try {
    const { data } = await devices.laptop.client.auth.getSession();
    return Boolean(data?.session);
  } catch (error) {
    return null;
  }
}
const settleBy = Date.now() + ${SETTLE_CAP_MS};
for (;;) {
  let known = 200;
  try {
    known = await stillKnown(devices.laptop.access);
  } catch (error) {
    known = 0;
  }
  result.held = await heldNow();
  if (known !== 200 && result.held === false) break;
  if (Date.now() >= settleBy) break;
  await sleep(${SETTLE_POLL_MS});
}
for (const [label, entry] of Object.entries(devices)) {
  result.after[label] = await standing(entry.refresh);
}
result.stage = 'done';
finish();
`;
