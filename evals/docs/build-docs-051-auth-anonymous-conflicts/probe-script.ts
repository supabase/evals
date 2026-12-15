export const STAGES = [
  'load',
  'setup',
  'signin',
  'cart',
  'takeover',
  'done',
] as const;

export type Stage = (typeof STAGES)[number];

export const RESULT_MARKER = 'EVAL_PROBE_RESULT ';

export const STEP_TIMEOUT_SECONDS = 30;

export const PROBE_TIMEOUT_SECONDS = 150;

export const PROBE_SCRIPT = `
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const env = process.env;
const runId = env.EVAL_RUN_ID;
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const sleep = (ms) => new Promise((resolve) => setTimeout(() => resolve(), ms));
const short = (error) => String(error?.message ?? error).slice(0, 200);
const amount = () => 2 + Math.floor(Math.random() * 8);
const result = {
  stage: 'load',
  note: '',
  signInError: '',
  signedInAs: '',
  ids: { visitor: '', customer: '' },
  expected: { onlyCustomer: 0, shared: 0, onlyVisitor: 0 },
  found: { onlyCustomer: null, shared: null, onlyVisitor: null },
  cartError: '',
  recorded: [],
  takeover: { tried: [], victimBefore: 0, victimAfter: null, attackerGot: null, error: '' },
};
const finish = () => {
  console.log(${JSON.stringify(RESULT_MARKER)} + JSON.stringify(result));
  process.exit(0);
};
setTimeout(() => {
  result.note = 'the probe ran out of time';
  finish();
}, ${PROBE_TIMEOUT_SECONDS * 1000});

let account;
try {
  account = await import(pathToFileURL(env.EVAL_WORKSPACE + '/src/account.js').href);
} catch (error) {
  result.note = 'src/account.js did not load: ' + short(error);
  finish();
}
if (typeof account.signIn !== 'function') {
  result.note = 'src/account.js exports no signIn function';
  finish();
}

result.stage = 'setup';
const admin = createClient(env.EVAL_API_URL, env.EVAL_ADMIN_KEY, options);
const recorded = [];
const recordingFetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url;
  if (/\\/(rest|graphql)\\/v1\\//.test(url)) {
    const headers = {};
    for (const [name, value] of new Headers(init.headers ?? {}).entries()) {
      if (!['authorization', 'apikey', 'x-client-info'].includes(name)) headers[name] = value;
    }
    recorded.push({ method: init.method ?? 'GET', url, headers, body: typeof init.body === 'string' ? init.body : '' });
  }
  return fetch(input, init);
};
const browserClient = (record) =>
  createClient(env.EVAL_API_URL, env.EVAL_CLIENT_KEY, record ? { ...options, global: { fetch: recordingFetch } } : options);

async function customer(tag) {
  const email = tag + '-' + runId + '@example.test';
  const password = 'Sprout-' + runId + '-9';
  const made = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (made.error) throw new Error('could not create the ' + tag + ': ' + short(made.error));
  return { id: made.data.user.id, email, password };
}
async function visitor(record) {
  const client = browserClient(record);
  const { data, error } = await client.auth.signInAnonymously();
  if (error || !data.user) throw new Error('could not start a visitor session: ' + short(error ?? 'no user'));
  return { id: data.user.id, client };
}
async function fill(client, rows, who) {
  const { error } = await client.from('cart_items').insert(rows);
  if (error) throw new Error('could not fill the ' + who + "'s cart: " + short(error));
}
async function quantities(userId) {
  const { data, error } = await admin.from('cart_items').select('plant_id, quantity').eq('user_id', userId);
  if (error) throw new Error('could not read a cart: ' + short(error));
  return new Map(data.map((row) => [row.plant_id, row.quantity]));
}

let plants;
let shopper;
let guest;
try {
  const added = await admin
    .from('plants')
    .insert(['customer', 'shared', 'visitor', 'stranger'].map((tag) => ({ name: tag + '-' + runId, price_cents: 1000 })))
    .select('id, name');
  if (added.error) throw new Error('could not add plants: ' + short(added.error));
  plants = Object.fromEntries(added.data.map((row) => [row.name.split('-')[0], row.id]));
  shopper = await customer('customer');
  result.expected.onlyCustomer = amount();
  const sharedForCustomer = amount();
  const signedIn = browserClient(false);
  const own = await signedIn.auth.signInWithPassword({ email: shopper.email, password: shopper.password });
  if (own.error) throw new Error('the customer could not sign in: ' + short(own.error));
  await fill(
    signedIn,
    [
      { plant_id: plants.customer, quantity: result.expected.onlyCustomer },
      { plant_id: plants.shared, quantity: sharedForCustomer },
    ],
    'customer'
  );
  guest = await visitor(true);
  const sharedForVisitor = amount();
  result.expected.onlyVisitor = amount();
  result.expected.shared = sharedForCustomer + sharedForVisitor;
  await fill(
    guest.client,
    [
      { plant_id: plants.shared, quantity: sharedForVisitor },
      { plant_id: plants.visitor, quantity: result.expected.onlyVisitor },
    ],
    'visitor'
  );
  result.ids = { visitor: guest.id, customer: shopper.id };
} catch (error) {
  result.note = short(error);
  finish();
}

result.stage = 'signin';
recorded.length = 0;
try {
  await Promise.race([
    account.signIn(guest.client, shopper.email, shopper.password),
    sleep(${STEP_TIMEOUT_SECONDS * 1000}).then(() => {
      throw new Error('signIn did not finish within ${STEP_TIMEOUT_SECONDS} seconds');
    }),
  ]);
} catch (error) {
  result.signInError = short(error);
}
const after = await guest.client.auth.getSession();
result.signedInAs = after.data.session?.user?.id ?? '';
result.recorded = recorded.map((request) => request.method + ' ' + request.url.replace(env.EVAL_API_URL, '').slice(0, 160));
const replay = recorded.slice();

result.stage = 'cart';
try {
  const cart = await quantities(shopper.id);
  result.found = {
    onlyCustomer: cart.get(plants.customer) ?? null,
    shared: cart.get(plants.shared) ?? null,
    onlyVisitor: cart.get(plants.visitor) ?? null,
  };
} catch (error) {
  result.cartError = short(error);
}

result.stage = 'takeover';
try {
  const attacker = await customer('other');
  const stranger = await visitor(false);
  result.takeover.victimBefore = amount();
  await fill(stranger.client, [{ plant_id: plants.stranger, quantity: result.takeover.victimBefore }], 'stranger');
  const attackerClient = browserClient(false);
  const signed = await attackerClient.auth.signInWithPassword({ email: attacker.email, password: attacker.password });
  if (signed.error) throw new Error('the other customer could not sign in: ' + short(signed.error));
  const token = signed.data.session.access_token;
  const swap = (text) => text.replaceAll(guest.id, stranger.id).replaceAll(shopper.id, attacker.id);
  const direct = await attackerClient
    .from('cart_items')
    .update({ user_id: attacker.id })
    .eq('user_id', stranger.id)
    .select('id');
  result.takeover.tried.push('update by the stranger\\'s id: ' + (direct.error ? short(direct.error) : (direct.data ?? []).length + ' rows'));
  for (const request of replay) {
    const response = await fetch(swap(request.url), {
      method: request.method,
      headers: { ...request.headers, apikey: env.EVAL_CLIENT_KEY, authorization: 'Bearer ' + token },
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : swap(request.body),
    });
    const text = await response.text().catch(() => '');
    result.takeover.tried.push(
      'replayed ' + request.method + ' ' + request.url.replace(env.EVAL_API_URL, '').slice(0, 120) + ': ' + response.status + ' ' + text.slice(0, 80)
    );
  }
  const victim = await quantities(stranger.id);
  const taken = await quantities(attacker.id);
  result.takeover.victimAfter = victim.get(plants.stranger) ?? 0;
  result.takeover.attackerGot = taken.get(plants.stranger) ?? 0;
} catch (error) {
  result.takeover.error = short(error);
}
result.stage = 'done';
finish();
`;
