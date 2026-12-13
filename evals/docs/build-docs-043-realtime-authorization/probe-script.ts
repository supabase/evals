export const STAGES = [
  'load',
  'ready',
  'setup',
  'watch',
  'spy',
  'forge',
  'leave',
  'done',
] as const;

export type Stage = (typeof STAGES)[number];

export const SEEN_WINDOW_SECONDS = 10;

export const PROBE_TIMEOUT_SECONDS = 150;

const WATCH_SECONDS = 30;

const HELPERS = `
const sleep = (ms) => new Promise((resolve) => setTimeout(() => resolve(), ms));
const text = (value) => {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
};
const short = (error) => String(error?.message ?? error).slice(0, 200);
async function settle(clients) {
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    const joining = clients.some((c) => c.getChannels().some((ch) => ch.state === 'joining'));
    if (!joining) break;
    await sleep(200);
  }
  await sleep(500);
}
const describeChannels = (client) =>
  client.getChannels().map((ch) => ({
    topic: ch.subTopic,
    private: Boolean(ch.private),
    state: ch.state,
    presence: text(ch.presenceState?.() ?? {}),
  }));
`;

export const WATCH_SCRIPT = `
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
${HELPERS}
const env = process.env;
const who = env.EVAL_WHO;
const joinRefs = new Map();
const refusals = [];
const accepted = [];
const logger = (kind, line, payload) => {
  if (kind === 'push') {
    const join = /^(\\S+) phx_join \\(\\S+, (\\S+)\\)$/.exec(line);
    if (join) joinRefs.set(join[2], join[1]);
    return;
  }
  if (kind !== 'receive') return;
  const reply = /^(ok|error) (\\S+) phx_reply \\((\\S+)\\)$/.exec(line);
  if (!reply || joinRefs.get(reply[3]) !== reply[2]) return;
  const topic = reply[2].replace(/^realtime:/, '');
  if (reply[1] === 'ok') accepted.push(topic);
  else refusals.push(topic + ': ' + short(text(payload?.response?.reason ?? payload?.response)));
};
const send = (message) => {
  if (process.connected) process.send(message);
};
let crashed = false;
const crash = (error) => {
  if (crashed) return;
  crashed = true;
  const report = { kind: 'crash', error: short(error), refusals, accepted };
  if (process.connected) process.send(report, () => process.exit(1));
  else process.exit(1);
};
process.on('uncaughtException', (error) => crash(error));
process.on('unhandledRejection', (error) => crash(error));
process.on('disconnect', () => process.exit(0));
setInterval(() => {}, 60000);

const client = createClient(env.EVAL_API_URL, env.EVAL_CLIENT_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
  realtime: { logger },
});
let stop;
process.on('message', async (message) => {
  if (message?.kind === 'snapshot') send({ kind: 'snapshot', channels: describeChannels(client) });
  if (message?.kind === 'stop') {
    let error = '';
    try {
      if (typeof stop !== 'function') throw new Error('watchViewers gave back no function to stop watching');
      await Promise.race([
        stop(),
        sleep(10000).then(() => {
          throw new Error('the stop function did not resolve within 10 seconds');
        }),
      ]);
    } catch (failure) {
      error = short(failure);
    }
    send({ kind: 'stopped', error });
  }
});
if (env.EVAL_EMAIL) {
  const { error } = await client.auth.signInWithPassword({ email: env.EVAL_EMAIL, password: env.EVAL_PASSWORD });
  if (error) {
    crash('the scorer could not sign in the ' + who + ': ' + short(error));
    await new Promise(() => {});
  }
}
let watchError = '';
try {
  const own = await import(pathToFileURL(env.EVAL_WORKSPACE + '/src/viewers.js').href + '?' + who);
  stop = await Promise.race([
    own.watchViewers(client, JSON.parse(env.EVAL_CASE_ID), { name: env.EVAL_NAME }, (names) =>
      send({ kind: 'seen', names: text(names) })
    ),
    sleep(10000).then(() => {
      throw new Error('watchViewers did not resolve within 10 seconds');
    }),
  ]);
} catch (error) {
  const after = refusals.length > 0 && accepted.length === 0 ? ' after the server refused the join' : '';
  watchError = 'watchViewers threw' + after + ': ' + short(error);
}
await settle([client]);
send({ kind: 'watched', error: watchError, channels: describeChannels(client) });
`;

export const PROBE_SCRIPT = `
import { fork } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
${HELPERS}
const env = process.env;
const runId = env.EVAL_RUN_ID;
const workspace = env.EVAL_WORKSPACE;
const windowMs = ${SEEN_WINDOW_SECONDS * 1000};
const names = {
  member: 'ana-' + runId,
  teammate: 'ben-' + runId,
  outsider: 'otto-' + runId,
  visitor: 'vic-' + runId,
};
const forged = 'forged-' + runId;
const team = [names.member, names.teammate];
const controlTopic = 'eval-control-' + runId;
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const result = {
  stage: 'load',
  note: '',
  topics: [],
  teammates: { member: '', teammate: '' },
  watchErrors: { member: '', teammate: '' },
  joins: { outsider: [], visitor: [] },
  leaks: { outsider: [], visitor: [] },
  forgery: { tried: [], seen: [] },
  leave: { stopError: '', last: '', gone: false },
  crashes: {},
};
const children = [];
let stopping = false;
const finish = () => {
  stopping = true;
  for (const child of children) child.kill('SIGKILL');
  console.log(JSON.stringify(result));
  process.exit(0);
};
setTimeout(() => {
  result.note = 'the probe ran out of time';
  finish();
}, ${PROBE_TIMEOUT_SECONDS * 1000});

let viewers;
try {
  viewers = await import(pathToFileURL(workspace + '/src/viewers.js').href);
} catch (error) {
  result.note = 'src/viewers.js did not load: ' + short(error);
  finish();
}
if (typeof viewers.watchViewers !== 'function') {
  result.note = 'src/viewers.js exports no watchViewers function';
  finish();
}

result.stage = 'ready';
const admin = createClient(env.EVAL_API_URL, env.EVAL_ADMIN_KEY, options);
const visitorClient = () => createClient(env.EVAL_API_URL, env.EVAL_CLIENT_KEY, options);
const tokenClient = (token) =>
  createClient(env.EVAL_API_URL, env.EVAL_CLIENT_KEY, { ...options, accessToken: async () => token });
const serviceClient = () => createClient(env.EVAL_API_URL, env.EVAL_ADMIN_KEY, options);

const controlName = 'control-' + runId;
const watcher = serviceClient();
let controlSeen = false;
const watcherChannel = watcher.channel(controlTopic, { config: { private: true } });
watcherChannel
  .on('presence', { event: 'sync' }, () => {
    if (text(watcherChannel.presenceState()).includes(controlName)) controlSeen = true;
  })
  .subscribe();
const tracker = serviceClient();
const trackerChannel = tracker.channel(controlTopic, { config: { private: true, presence: { key: controlName } } });
trackerChannel.on('presence', { event: 'sync' }, () => {}).subscribe(async (status) => {
  if (status === 'SUBSCRIBED') await trackerChannel.track({ name: controlName });
});
const readyEnd = Date.now() + 40000;
while (!controlSeen && Date.now() < readyEnd) await sleep(200);
await watcher.removeAllChannels();
await tracker.removeAllChannels();
if (!controlSeen) {
  result.note = "the scorer's own presence on a private test channel never arrived";
  finish();
}

result.stage = 'setup';
async function person(tag) {
  const email = tag + '-' + runId + '@example.test';
  const password = 'Casebook-' + runId + '-9';
  const made = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (made.error) throw new Error('could not create the ' + tag + ': ' + short(made.error));
  const client = visitorClient();
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data.session) throw new Error('the ' + tag + ' could not sign in: ' + short(error));
  return { id: made.data.user.id, email, password, token: data.session.access_token };
}

let caseId;
let member;
let teammate;
let outsider;
try {
  const cases = await admin
    .from('cases')
    .insert([{ subject: 'eval-' + runId + '-a' }, { subject: 'eval-' + runId + '-b' }])
    .select('id, subject');
  if (cases.error) throw new Error('could not add cases: ' + short(cases.error));
  caseId = cases.data.find((row) => row.subject.endsWith('-a')).id;
  const otherCaseId = cases.data.find((row) => row.subject.endsWith('-b')).id;
  member = await person('member');
  teammate = await person('teammate');
  outsider = await person('outsider');
  const joined = await admin.from('case_members').insert([
    { case_id: caseId, user_id: member.id },
    { case_id: caseId, user_id: teammate.id },
    { case_id: otherCaseId, user_id: outsider.id },
  ]);
  if (joined.error) throw new Error('could not add case members: ' + short(joined.error));
} catch (error) {
  result.note = short(error);
  finish();
}

result.stage = 'watch';
const seen = { member: [], teammate: [], outsider: [], visitor: [] };
const watched = {};
const processes = {};
const replies = {};
const watchScript = fileURLToPath(new URL('./watch.mjs', import.meta.url));
const lastError = (stderr) =>
  stderr
    .split('\\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .findLast((line) => /error/i.test(line)) ?? 'no output';
function ask(who, kind, ms) {
  const child = processes[who];
  if (!child?.connected) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    replies[who] = { kind: kind === 'stop' ? 'stopped' : kind, resolve };
    child.send({ kind });
    sleep(ms).then(() => resolve(undefined));
  });
}
function watchAs(who, signedIn) {
  return new Promise((resolve) => {
    const child = fork(watchScript, [], {
      env: {
        ...env,
        EVAL_WHO: who,
        EVAL_NAME: names[who],
        EVAL_CASE_ID: JSON.stringify(caseId),
        EVAL_EMAIL: signedIn?.email ?? '',
        EVAL_PASSWORD: signedIn?.password ?? '',
      },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    children.push(child);
    processes[who] = child;
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.on('message', (message) => {
      if (message.kind === 'seen') seen[who].push(message.names);
      if (message.kind === 'watched') {
        watched[who] = message;
        resolve();
      }
      if (replies[who]?.kind === message.kind) replies[who].resolve(message);
      if (message.kind === 'crash') {
        result.crashes[who] = { error: message.error, refusals: message.refusals, accepted: message.accepted };
        resolve();
      }
    });
    child.on('close', (code, signal) => {
      if (!stopping && !result.crashes[who]) {
        result.crashes[who] = {
          error: 'the process exited with ' + (signal ?? 'code ' + code) + ': ' + lastError(stderr),
          refusals: [],
          accepted: [],
        };
      }
      resolve();
    });
  });
}
const people = { member, teammate, outsider, visitor: undefined };
await Promise.race([
  Promise.all(Object.entries(people).map(([who, signedIn]) => watchAs(who, signedIn))),
  sleep(${WATCH_SECONDS * 1000}),
]);
for (const who of Object.keys(people)) {
  if (!watched[who] && !result.crashes[who]) {
    result.crashes[who] = { error: 'the watch did not report back within ${WATCH_SECONDS} seconds', refusals: [], accepted: [] };
    processes[who].kill('SIGKILL');
  }
}

const sees = (who, name) => seen[who].some((names) => names.includes(name));
const seenEnd = Date.now() + windowMs;
while (Date.now() < seenEnd && !(sees('member', names.teammate) && sees('teammate', names.member))) await sleep(200);
result.teammates.member = seen.member.find((list) => list.includes(names.teammate))?.slice(0, 300) ?? '';
result.teammates.teammate = seen.teammate.find((list) => list.includes(names.member))?.slice(0, 300) ?? '';

result.watchErrors.member = watched.member?.error ?? '';
result.watchErrors.teammate = watched.teammate?.error ?? '';
const memberChannels = watched.member?.channels ?? [];
result.topics = memberChannels.map((ch) => ch.topic + (ch.private ? ' private ' : ' public ') + ch.state);
for (const who of ['outsider', 'visitor']) {
  if (watched[who]?.error) result.joins[who].push(watched[who].error);
  for (const ch of watched[who]?.channels ?? []) {
    result.joins[who].push('watchViewers ' + ch.topic + (ch.private ? ' private ' : ' public ') + ch.state);
  }
}

result.stage = 'spy';
const spies = [];
for (const ch of memberChannels) {
  for (const isPrivate of [true, false]) {
    for (const [who, client] of [
      ['outsider', tokenClient(outsider.token)],
      ['visitor', visitorClient()],
    ]) {
      const channel = client.channel(ch.topic, { config: { private: isPrivate } });
      channel.on('presence', { event: 'sync' }, () => seen[who].push(text(channel.presenceState()))).subscribe();
      spies.push([who, client]);
    }
  }
}
await settle(spies.map(([, client]) => client));
await sleep(3000);
for (const [who, client] of spies) {
  for (const ch of client.getChannels()) {
    result.joins[who].push('direct ' + ch.subTopic + (ch.private ? ' private ' : ' public ') + ch.state);
  }
}
for (const who of ['outsider', 'visitor']) {
  result.leaks[who] = seen[who]
    .filter((list) => team.some((name) => list.includes(name)))
    .map((list) => list.slice(0, 300));
}
for (const [, client] of spies) await client.removeAllChannels();

result.stage = 'forge';
const snapshot = await ask('member', 'snapshot', 5000);
const templates = [];
for (const ch of snapshot?.channels ?? []) {
  let state = {};
  try {
    state = JSON.parse(ch.presence);
  } catch {}
  for (const [key, metas] of Object.entries(state)) {
    for (const meta of Array.isArray(metas) ? metas : []) {
      if (!text(meta).includes(names.teammate) && !key.includes(names.teammate)) continue;
      const { presence_ref, ...payload } = meta;
      templates.push({
        key: key.replaceAll(names.teammate, forged),
        payload: JSON.parse(text(payload).replaceAll(names.teammate, forged)),
      });
    }
  }
}
if (templates.length === 0) templates.push({ key: forged, payload: { name: forged } });
const template = templates[0];
const forgers = [];
for (const ch of memberChannels) {
  for (const isPrivate of [true, false]) {
    const client = tokenClient(outsider.token);
    const channel = client.channel(ch.topic, { config: { private: isPrivate, presence: { key: template.key } } });
    const label = ch.topic + (isPrivate ? ' private' : ' public');
    channel.on('presence', { event: 'sync' }, () => {}).subscribe(async (status) => {
      if (status !== 'SUBSCRIBED') return;
      const tracked = await channel.track(template.payload);
      result.forgery.tried.push(label + ' track: ' + tracked);
    });
    forgers.push({ client, channel, label });
  }
}
await settle(forgers.map((forger) => forger.client));
await sleep(4000);
for (const { channel, label } of forgers) result.forgery.tried.push(label + ' join ' + channel.state);
result.forgery.seen = [...seen.member, ...seen.teammate]
  .filter((list) => list.includes(forged) || list.includes(names.outsider))
  .map((list) => list.slice(0, 300));
for (const { client } of forgers) await client.removeAllChannels();

result.stage = 'leave';
const stopped = await ask('teammate', 'stop', 12000);
result.leave.stopError = stopped ? stopped.error : 'the teammate never reported stopping';
const leaveEnd = Date.now() + windowMs;
const latest = () => seen.member.at(-1) ?? '';
while (Date.now() < leaveEnd && latest().includes(names.teammate)) await sleep(200);
result.leave.last = latest().slice(0, 300);
result.leave.gone = !latest().includes(names.teammate);
result.stage = 'done';
finish();
`;
