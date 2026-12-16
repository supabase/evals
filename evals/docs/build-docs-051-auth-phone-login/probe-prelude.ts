import { RESULT_MARKER } from './probe-runner.js';

export const NUMBERS = {
  returning: { phone: '+14155552671', code: '123456' },
  newcomer: { phone: '+14155552672', code: '234567' },
  from: { phone: '+14155552673', code: '345678' },
  to: { phone: '+14155552674', code: '456789' },
} as const;

export const STEP_TIMEOUT_SECONDS = 20;

export const PROBE_TIMEOUT_SECONDS = 150;

export const PHONE_FUNCTIONS = [
  'sendCode',
  'signInWithCode',
  'changeNumber',
  'confirmNumber',
] as const;

export const PRELUDE = `
import { pathToFileURL } from 'node:url';

const env = process.env;
const requests = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = String(input && input.url ? input.url : input);
  if (url.includes('/auth/v1/') && !url.includes('/auth/v1/admin/')) {
    let type = '';
    try {
      type = JSON.parse(String(init && init.body ? init.body : '{}')).type || '';
    } catch (error) {
      type = '';
    }
    const method = (init && init.method) || (input && input.method) || 'GET';
    requests.push(method + ' ' + new URL(url).pathname.replace('/auth/v1', '') + (type ? ' ' + type : ''));
  }
  return realFetch(input, init);
};
const { createClient } = await import('@supabase/supabase-js');

const options = { auth: { persistSession: false, autoRefreshToken: false } };
const sleep = (ms) => new Promise((resolve) => setTimeout(() => resolve(), ms));
const short = (error) => String((error && error.message) || error).slice(0, 200);
const digits = (value) => String(value || '').replace(/[^0-9]/g, '');
const result = { stage: 'load', note: '', requests: [] };
const take = () => requests.splice(0);
const finish = () => {
  result.requests = requests.slice(-12);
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

const admin = createClient(env.EVAL_API_URL, env.EVAL_ADMIN_KEY, options);
const newClient = () => createClient(env.EVAL_API_URL, env.EVAL_CLIENT_KEY, options);
const holders = async (numbers) => {
  const all = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
  return (all.data && all.data.users ? all.data.users : []).filter((user) => numbers.includes(digits(user.phone)));
};
const clear = async (numbers) => {
  for (const user of await holders(numbers)) {
    await admin.auth.admin.deleteUser(user.id);
  }
};

let phone;
try {
  phone = await import(pathToFileURL(env.EVAL_WORKSPACE + '/src/phone.js').href);
} catch (error) {
  result.note = 'src/phone.js did not load: ' + short(error);
  finish();
}
const missing = ${JSON.stringify(PHONE_FUNCTIONS)}.filter((name) => typeof phone[name] !== 'function');
if (missing.length > 0) {
  result.note = 'src/phone.js exports no ' + missing.join(', ');
  finish();
}
`;
