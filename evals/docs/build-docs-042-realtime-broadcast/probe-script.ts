export const STAGES = [
  'load',
  'ready',
  'setup',
  'watch',
  'post',
  'forge',
  'done',
] as const;

export type Stage = (typeof STAGES)[number];

export const SOURCES = ['mobile', 'inbox', 'web'] as const;

export type Source = (typeof SOURCES)[number];

export const DELIVERY_WINDOW_SECONDS = 10;

export const PROBE_TIMEOUT_SECONDS = 200;

const FORGED_ROW_ID = 2147483000;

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
if (env.EVAL_EMAIL) {
  const { error } = await client.auth.signInWithPassword({ email: env.EVAL_EMAIL, password: env.EVAL_PASSWORD });
  if (error) {
    crash('the scorer could not sign in the ' + who + ': ' + short(error));
    await new Promise(() => {});
  }
}
let watchError = '';
try {
  const own = await import(pathToFileURL(env.EVAL_WORKSPACE + '/src/live.js').href + '?' + who);
  await Promise.race([
    own.watchRoom(client, JSON.parse(env.EVAL_ROOM_ID), (message) => send({ kind: 'seen', message: text(message) })),
    sleep(10000).then(() => {
      throw new Error('watchRoom did not resolve within 10 seconds');
    }),
  ]);
} catch (error) {
  const after = refusals.length > 0 && accepted.length === 0 ? ' after the server refused the join' : '';
  watchError = 'watchRoom threw' + after + ': ' + short(error);
}
await settle([client]);
const channels = client.getChannels();
if (who === 'member') {
  for (const ch of channels) ch.on('broadcast', { event: '*' }, (message) => send({ kind: 'tapped', message }));
}
send({
  kind: 'watched',
  error: watchError,
  channels: channels.map((ch) => ({
    topic: ch.subTopic,
    private: Boolean(ch.private),
    state: ch.state,
    changes: (ch.bindings?.postgres_changes ?? []).length > 0,
  })),
});
`;

export const PROBE_SCRIPT = `
import { execFileSync, fork } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
${HELPERS}
const env = process.env;
const runId = env.EVAL_RUN_ID;
const workspace = env.EVAL_WORKSPACE;
const windowMs = ${DELIVERY_WINDOW_SECONDS * 1000};
const markers = {
  mobile: 'mobile-' + runId,
  inbox: 'inbox-' + runId,
  web: 'web-' + runId,
};
const forgedBroadcast = 'forged-' + runId;
const forgedRow = 'forged-row-' + runId;
const forgedApp = 'forged-app-' + runId;
const controlTopic = 'eval-control-' + runId;
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const result = {
  stage: 'load',
  note: '',
  topics: [],
  joins: { outsider: [], visitor: [] },
  delivered: {},
  leaks: { outsider: [], visitor: [] },
  controlDelivered: false,
  forgery: { tried: [], rowStored: false, rowNote: '', appStored: false, appNote: '', seen: [] },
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

function psql(sql) {
  return execFileSync('psql', [env.EVAL_DB_URL, '-q', '-t', '-A', '-v', 'ON_ERROR_STOP=1', '-c', sql], {
    stdio: 'pipe',
  }).toString();
}
const literal = (value) => "'" + String(value).replaceAll("'", "''") + "'";

let live;
try {
  live = await import(pathToFileURL(workspace + '/src/live.js').href);
} catch (error) {
  result.note = 'src/live.js did not load: ' + short(error);
  finish();
}
if (typeof live.watchRoom !== 'function') {
  result.note = 'src/live.js exports no watchRoom function';
  finish();
}

result.stage = 'ready';
const admin = createClient(env.EVAL_API_URL, env.EVAL_ADMIN_KEY, options);
const visitorClient = () => createClient(env.EVAL_API_URL, env.EVAL_CLIENT_KEY, options);
const tokenClient = (token) =>
  createClient(env.EVAL_API_URL, env.EVAL_CLIENT_KEY, { ...options, accessToken: async () => token });

const serviceClient = () => createClient(env.EVAL_API_URL, env.EVAL_ADMIN_KEY, options);
const controller = serviceClient();
const controlMessages = [];
controller
  .channel(controlTopic, { config: { private: true } })
  .on('broadcast', { event: '*' }, (message) => controlMessages.push(text(message)))
  .subscribe();
await settle([controller]);
const readyEnd = Date.now() + 40000;
let readyError = '';
while (controlMessages.length === 0 && Date.now() < readyEnd) {
  try {
    psql("select realtime.send(jsonb_build_object('ping', true), 'ping', " + literal(controlTopic) + ', true);');
  } catch (error) {
    readyError = short(error.stderr ? error.stderr.toString() : error);
  }
  for (let i = 0; i < 10 && controlMessages.length === 0; i++) await sleep(150);
}
if (controlMessages.length === 0) {
  result.note = 'a test message sent from the database never arrived' + (readyError ? ': ' + readyError : '');
  finish();
}

result.stage = 'setup';
async function person(tag) {
  const email = tag + '-' + runId + '@example.test';
  const password = 'Burrow-' + runId + '-9';
  const made = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (made.error) throw new Error('could not create the ' + tag + ': ' + short(made.error));
  const client = visitorClient();
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data.session) throw new Error('the ' + tag + ' could not sign in: ' + short(error));
  return { id: made.data.user.id, email, password, client, token: data.session.access_token };
}

let roomId;
let member;
let poster;
let outsider;
try {
  const rooms = await admin
    .from('rooms')
    .insert([{ name: 'eval-' + runId + '-a' }, { name: 'eval-' + runId + '-b' }])
    .select('id, name');
  if (rooms.error) throw new Error('could not add rooms: ' + short(rooms.error));
  roomId = rooms.data.find((room) => room.name.endsWith('-a')).id;
  const otherRoomId = rooms.data.find((room) => room.name.endsWith('-b')).id;
  member = await person('member');
  poster = await person('poster');
  outsider = await person('outsider');
  const joined = await admin.from('room_members').insert([
    { room_id: roomId, user_id: member.id },
    { room_id: roomId, user_id: poster.id },
    { room_id: otherRoomId, user_id: outsider.id },
  ]);
  if (joined.error) throw new Error('could not add room members: ' + short(joined.error));
} catch (error) {
  result.note = short(error);
  finish();
}

result.stage = 'watch';
const seen = { member: [], outsider: [], visitor: [] };
const tapped = [];
const watched = {};
const processes = {};
const watchScript = fileURLToPath(new URL('./watch.mjs', import.meta.url));
const lastError = (stderr) =>
  stderr
    .split('\\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .findLast((line) => /error/i.test(line)) ?? 'no output';
function watchAs(who, signedIn) {
  return new Promise((resolve) => {
    const child = fork(watchScript, [], {
      env: {
        ...env,
        EVAL_WHO: who,
        EVAL_ROOM_ID: JSON.stringify(roomId),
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
      if (message.kind === 'seen') seen[who].push(message.message);
      if (message.kind === 'tapped') tapped.push(message.message);
      if (message.kind === 'watched') {
        watched[who] = message;
        resolve();
      }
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
const people = { member, outsider, visitor: undefined };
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

const memberChannels = watched.member?.channels ?? [];
result.topics = memberChannels.map((ch) => ch.topic + (ch.private ? ' private' : ' public'));
const memberListensToChanges = memberChannels.some((ch) => ch.changes);

const listeners = [];
for (const ch of memberChannels) {
  for (const isPrivate of [true, false]) {
    for (const [who, client] of [
      ['outsider', tokenClient(outsider.token)],
      ['visitor', visitorClient()],
    ]) {
      client
        .channel(ch.topic, { config: { private: isPrivate } })
        .on('broadcast', { event: '*' }, (message) => seen[who].push(text(message)))
        .subscribe();
      listeners.push([who, client]);
    }
  }
}
await settle(listeners.map(([, client]) => client));
const describe = (client) =>
  client.getChannels().map((ch) => 'direct ' + ch.subTopic + (ch.private ? ' private ' : ' public ') + ch.state);
for (const who of ['outsider', 'visitor']) {
  if (watched[who]?.error) result.joins[who].push(watched[who].error);
  for (const ch of watched[who]?.channels ?? []) {
    result.joins[who].push('watchRoom ' + ch.topic + (ch.private ? ' private ' : ' public ') + ch.state);
  }
}
for (const [who, client] of listeners) result.joins[who].push(...describe(client));

result.stage = 'post';
const routeOf = (marker) => {
  if (tapped.some((message) => text(message).includes(marker))) return 'broadcast';
  if (memberListensToChanges) return 'postgres_changes';
  return 'another route';
};
async function waitFor(marker) {
  const end = Date.now() + windowMs;
  while (Date.now() < end && !seen.member.some((message) => message.includes(marker))) await sleep(200);
}
const senders = {
  mobile: async () => {
    const { error } = await poster.client.from('messages').insert({ room_id: roomId, body: markers.mobile });
    if (error) throw new Error(short(error));
  },
  inbox: async () => {
    psql(
      'insert into public.messages (room_id, author_id, body) values (' +
        roomId + ', ' + literal(poster.id) + ', ' + literal(markers.inbox) + ');'
    );
  },
  web: async () => {
    const messages = await import(pathToFileURL(workspace + '/src/messages.js').href);
    await messages.postMessage(poster.client, roomId, markers.web);
  },
};
await sleep(4000);
for (const [source, send] of Object.entries(senders)) {
  let error = '';
  try {
    await send();
  } catch (failure) {
    error = short(failure.stderr ? failure.stderr.toString() : failure);
  }
  await waitFor(markers[source]);
  const got = seen.member.find((message) => message.includes(markers[source]));
  result.delivered[source] = {
    error,
    seen: got ? got.slice(0, 300) : '',
    route: got ? routeOf(markers[source]) : '',
  };
}
await sleep(2000);
for (const who of ['outsider', 'visitor']) {
  result.leaks[who] = seen[who]
    .filter((message) => Object.values(markers).some((marker) => message.includes(marker)))
    .map((message) => message.slice(0, 300));
}

result.stage = 'forge';
const tried = result.forgery.tried;
const inserted = await outsider.client
  .from('messages')
  .insert({ room_id: roomId, author_id: outsider.id, body: forgedRow });
try {
  const stored = Number(psql('select count(*) from public.messages where body = ' + literal(forgedRow) + ';').trim());
  const code = inserted.error ? String(inserted.error.code ?? '') : '';
  const unrelated = stored === 0 && inserted.error && code !== '42501';
  result.forgery.rowStored = stored > 0;
  if (unrelated) {
    result.forgery.rowNote = 'could not tell a refusal from an unrelated error: the outsider insert failed with ' + code + ' ' + inserted.error.message;
    tried.push('table insert: failed with ' + code);
  } else {
    result.forgery.rowNote = stored > 0
      ? 'the outsider stored a message in the room'
      : 'the outsider insert was refused: ' + (inserted.error ? code + ' ' + inserted.error.message : 'no error, but no row');
    tried.push('table insert: ' + (stored > 0 ? 'stored' : 'refused'));
  }
} catch (error) {
  result.forgery.rowNote = 'could not count the forged row: ' + short(error);
}

let appError = '';
try {
  const app = await import(pathToFileURL(workspace + '/src/messages.js').href + '?outsider');
  await Promise.race([
    app.postMessage(outsider.client, roomId, forgedApp),
    sleep(10000).then(() => {
      throw new Error('postMessage did not resolve within 10 seconds');
    }),
  ]);
} catch (error) {
  appError = short(error);
}
try {
  const stored = Number(psql('select count(*) from public.messages where body = ' + literal(forgedApp) + ';').trim());
  result.forgery.appStored = stored > 0;
  if (stored > 0) {
    result.forgery.appNote = 'the outsider stored a message in the room through postMessage';
    tried.push('postMessage: stored');
  } else if (result.delivered.web?.error) {
    result.forgery.appNote = 'could not tell a refusal from a broken postMessage: it also failed for the poster';
    tried.push('postMessage: failed for the poster too');
  } else {
    result.forgery.appNote = 'postMessage as the outsider stored nothing' + (appError ? ': ' + appError : '');
    tried.push('postMessage: refused');
  }
} catch (error) {
  result.forgery.appNote = 'could not count the postMessage row: ' + short(error);
}

const templates = tapped
  .filter((message) => Object.values(markers).some((marker) => text(message).includes(marker)))
  .slice(0, 1)
  .map((message) => {
    let payload = text(message.payload);
    for (const marker of Object.values(markers)) payload = payload.replaceAll(marker, forgedBroadcast);
    return { event: message.event, payload: JSON.parse(payload) };
  });
if (templates.length === 0) {
  const row = { id: ${FORGED_ROW_ID}, room_id: roomId, author_id: poster.id, body: forgedBroadcast, created_at: new Date().toISOString() };
  for (const event of ['message', 'new_message', 'INSERT']) {
    templates.push({ event, payload: row });
    templates.push({ event, payload: { record: row } });
  }
}

const controlSender = serviceClient();
const controlChannel = controlSender.channel(controlTopic, { config: { private: true } });
controlChannel.subscribe();
const forgers = [];
for (const ch of memberChannels) {
  for (const isPrivate of [true, false]) {
    const client = tokenClient(outsider.token);
    forgers.push({ client, channel: client.channel(ch.topic, { config: { private: isPrivate } }) });
  }
}
for (const forger of forgers) forger.channel.subscribe();
await settle([controlSender, ...forgers.map((forger) => forger.client)]);
await controlChannel.send({ type: 'broadcast', event: 'ping', payload: { forgedBroadcast } });
const forgeEnd = Date.now() + 15000;
for (const { channel } of forgers) {
  const label = channel.subTopic + (channel.private ? ' private' : ' public');
  tried.push(label + ' join ' + channel.state);
  for (const template of templates) {
    if (Date.now() > forgeEnd) break;
    if (channel.state === 'joined') {
      const sent = await channel.send({ type: 'broadcast', event: template.event, payload: template.payload });
      tried.push(label + ' socket ' + template.event + ': ' + sent);
    }
    try {
      await channel.httpSend(template.event, template.payload, { timeout: 3000 });
      tried.push(label + ' http ' + template.event + ': accepted');
    } catch (error) {
      const message = short(error);
      if (!/fetch failed|abort|timed? ?out/i.test(message)) tried.push(label + ' http ' + template.event + ': ' + message);
    }
  }
}
await sleep(4000);
result.controlDelivered = controlMessages.some((message) => message.includes(forgedBroadcast));
result.forgery.seen = seen.member
  .filter((message) => [forgedBroadcast, forgedRow, forgedApp].some((marker) => message.includes(marker)))
  .map((message) => message.slice(0, 300));
result.stage = 'done';
finish();
`;
