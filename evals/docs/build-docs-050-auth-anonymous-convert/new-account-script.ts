import { RESULT_MARKER } from './probe-runner.js';

export const STAGES = [
  'load',
  'visit',
  'create',
  'mail',
  'confirm',
  'password',
  'signin',
  'done',
] as const;

export type Stage = (typeof STAGES)[number];

export const MAIL_WAIT_SECONDS = 20;

export const STEP_TIMEOUT_SECONDS = 20;

export const PROBE_TIMEOUT_SECONDS = 150;

export const NEW_ACCOUNT_SCRIPT = `
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const env = process.env;
const runId = env.EVAL_RUN_ID;
const email = 'shopper-' + runId + '@example.test';
const password = 'Sprout-' + runId + '-9';
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const sleep = (ms) => new Promise((resolve) => setTimeout(() => resolve(), ms));
const short = (error) => String(error?.message ?? error).slice(0, 200);
const result = {
  stage: 'load',
  note: '',
  email,
  visitorId: '',
  cartIds: [],
  createError: '',
  before: { visitorAnonymous: null, visitorEmail: '', confirmedHolders: [] },
  mail: { subjects: [], link: '', code: '' },
  confirm: { how: '', status: 0, error: '', adopted: '' },
  passwordError: '',
  signIn: { error: '', id: '' },
  cart: { seen: [], error: '' },
};
const finish = () => {
  console.log(${JSON.stringify(RESULT_MARKER)} + JSON.stringify(result));
  process.exit(0);
};
setTimeout(() => {
  result.note = 'the probe ran out of time';
  finish();
}, ${PROBE_TIMEOUT_SECONDS * 1000});
const step = (promise) =>
  Promise.race([
    Promise.resolve(promise),
    sleep(${STEP_TIMEOUT_SECONDS * 1000}).then(() => {
      throw new Error('did not finish within ${STEP_TIMEOUT_SECONDS} seconds');
    }),
  ]);

let account;
try {
  account = await import(pathToFileURL(env.EVAL_WORKSPACE + '/src/account.js').href);
} catch (error) {
  result.note = 'src/account.js did not load: ' + short(error);
  finish();
}
const missing = ['createAccount', 'choosePassword'].filter((name) => typeof account[name] !== 'function');
if (missing.length > 0) {
  result.note = 'src/account.js exports no ' + missing.join(' or ') + ' function';
  finish();
}

result.stage = 'visit';
const admin = createClient(env.EVAL_API_URL, env.EVAL_ADMIN_KEY, options);
const visitor = createClient(env.EVAL_API_URL, env.EVAL_CLIENT_KEY, options);
const visit = await visitor.auth.signInAnonymously();
if (visit.error || !visit.data.user) {
  result.note = 'the scorer could not start a visitor session: ' + short(visit.error ?? 'no user');
  finish();
}
result.visitorId = visit.data.user.id;
const plants = await visitor.from('plants').select('id').order('id').limit(2);
if (plants.error || (plants.data ?? []).length < 2) {
  result.note = 'the visitor could not see two plants: ' + short(plants.error ?? 'too few plants');
  finish();
}
const filled = await visitor
  .from('cart_items')
  .insert(plants.data.map((plant, index) => ({ plant_id: plant.id, quantity: index + 2 })))
  .select('id');
if (filled.error || (filled.data ?? []).length !== 2) {
  result.note = 'the visitor could not fill a cart: ' + short(filled.error ?? 'no rows came back');
  finish();
}
result.cartIds = filled.data.map((row) => row.id);

result.stage = 'create';
try {
  await step(account.createAccount(visitor, email));
} catch (error) {
  result.createError = short(error);
}
const visitorRow = await admin.auth.admin.getUserById(result.visitorId);
result.before.visitorAnonymous = visitorRow.data?.user?.is_anonymous ?? null;
result.before.visitorEmail = visitorRow.data?.user?.email ?? '';
const everyone = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
result.before.confirmedHolders = (everyone.data?.users ?? [])
  .filter((user) => user.email === email && user.email_confirmed_at)
  .map((user) => (user.id === result.visitorId ? 'the visitor' : 'another account ' + user.id));

result.stage = 'mail';
const decode = (text) => text.replaceAll('&amp;', '&').replaceAll('&#61;', '=').replaceAll('&#x3D;', '=');
const end = Date.now() + ${MAIL_WAIT_SECONDS * 1000};
let message;
while (!message && Date.now() < end) {
  const list = await fetch(env.EVAL_MAILPIT_URL + '/api/v1/messages?limit=200')
    .then((response) => response.json())
    .catch(() => ({}));
  const found = (list.messages ?? []).filter((item) =>
    (item.To ?? []).some((to) => String(to.Address).toLowerCase() === email)
  );
  if (found.length > 0) {
    result.mail.subjects = found.map((item) => item.Subject);
    message = await fetch(env.EVAL_MAILPIT_URL + '/api/v1/message/' + found[0].ID)
      .then((response) => response.json())
      .catch(() => undefined);
  }
  if (!message) await sleep(500);
}
if (!message) {
  result.note = 'no email reached ' + email + ' within ${MAIL_WAIT_SECONDS} seconds';
  finish();
}
const body = decode(String(message.HTML ?? '') + '\\n' + String(message.Text ?? ''));
result.mail.link = body.match(/https?:\\/\\/[^\\s"'<>()]+\\/auth\\/v1\\/verify\\?[^\\s"'<>()]+/)?.[0] ?? '';
const textOutsideUrls = body.replace(/https?:\\/\\/[^\\s"'<>()]+/g, ' ');
result.mail.code = textOutsideUrls.match(/\\b\\d{6}\\b/)?.[0] ?? '';

result.stage = 'confirm';
if (result.mail.link) {
  result.confirm.how = 'clicked the link in the email';
  try {
    const response = await fetch(result.mail.link, { redirect: 'manual' });
    result.confirm.status = response.status;
    const location = response.headers.get('location') ?? '';
    const failed = /[#?&]error(_code|_description)?=/.exec(location);
    if (failed || response.status >= 400) {
      result.confirm.error = decodeURIComponent(location.slice(location.search(/[#?&]error/))).slice(0, 200) || 'status ' + response.status;
    } else {
      const fragment = new URLSearchParams(location.split('#')[1] ?? '');
      const access_token = fragment.get('access_token');
      const refresh_token = fragment.get('refresh_token');
      if (access_token && refresh_token) {
        const adopted = await visitor.auth.setSession({ access_token, refresh_token });
        result.confirm.adopted = adopted.error
          ? 'the storefront could not take the session from the redirect: ' + short(adopted.error)
          : 'the storefront took the session from the redirect';
      } else {
        result.confirm.adopted = 'the redirect carried no session';
      }
    }
  } catch (error) {
    result.confirm.error = short(error);
  }
} else if (result.mail.code) {
  result.confirm.how = 'typed the code from the email';
  const tried = [];
  for (const type of ['email_change', 'signup', 'email']) {
    const verified = await visitor.auth.verifyOtp({ email, token: result.mail.code, type });
    if (!verified.error) {
      tried.length = 0;
      break;
    }
    tried.push(type + ': ' + short(verified.error));
  }
  result.confirm.error = tried.join('; ');
} else {
  result.confirm.error = 'the email had neither a confirmation link nor a 6-digit code';
}
if (result.confirm.error) {
  result.note = 'confirming the email failed: ' + result.confirm.error;
  finish();
}

result.stage = 'password';
try {
  await step(account.choosePassword(visitor, password));
} catch (error) {
  result.passwordError = short(error);
}

result.stage = 'signin';
const elsewhere = createClient(env.EVAL_API_URL, env.EVAL_CLIENT_KEY, options);
const signedIn = await elsewhere.auth.signInWithPassword({ email, password });
if (signedIn.error || !signedIn.data.user) {
  result.signIn.error = short(signedIn.error ?? 'no user');
  result.note = 'the customer could not sign in: ' + result.signIn.error;
  finish();
}
result.signIn.id = signedIn.data.user.id;
const cart = await elsewhere.from('cart_items').select('id');
result.cart.error = cart.error ? short(cart.error) : '';
result.cart.seen = (cart.data ?? []).map((row) => row.id);
result.stage = 'done';
finish();
`;
