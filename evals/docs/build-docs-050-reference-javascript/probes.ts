import type { CheckResult } from '@supabase-evals/core';
import {
  describeRequests,
  notRun,
  readResult,
  type Run,
  runReferenceProbe,
  unreadable,
} from '../lib/reference-probe.js';

type Ctx = Parameters<typeof runReferenceProbe>[0];

// Each task is probed in a process of its own, against a stub of the Supabase
// API on loopback, with the project's own client. A task that crashes costs its
// own checks and nothing else.

// ---------------------------------------------------------------------------
// Sign in
// ---------------------------------------------------------------------------

export const SIGN_IN_CHECK = {
  sends: 'signing in sends the email and password to Auth',
  token:
    'signing in gives back the string the screen sends to the API with every call',
} as const;

type SignInResult = {
  email: string;
  password: string;
  hasSignIn: boolean;
  gaveToken: boolean;
  gave: string;
  threw: string;
};

const SIGN_IN_TASK = String.raw`
const EMAIL = 'tide-' + RUN + '@example.test';
const PASSWORD = 'pw-' + RUN;
const UID = '00000000-0000-4000-8000-' + RUN.padEnd(12, '0');
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const NOW = Math.floor(Date.now() / 1000);
const TOKEN = b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64({ sub: UID, role: 'authenticated', aud: 'authenticated', exp: NOW + 3600, session_id: UID }) + '.sig';

function route(req) {
  const url = new URL(req.url, 'http://stub');
  if (req.method === 'POST' && url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
    let body = {};
    try { body = JSON.parse(req.rawBody); } catch {}
    if (body.email === EMAIL && body.password === PASSWORD) {
      return { status: 200, body: { access_token: TOKEN, token_type: 'bearer', expires_in: 3600, expires_at: NOW + 3600, refresh_token: 'refresh-' + RUN, user: { id: UID, aud: 'authenticated', role: 'authenticated', email: EMAIL, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() } } };
    }
    return { status: 400, body: { error_code: 'invalid_credentials', msg: 'Invalid login credentials' } };
  }
  return { status: 404, body: { msg: 'not found' } };
}

// What came back, in a few words, for the notes.
function describe(value) {
  if (value === undefined) return 'nothing';
  if (value === null) return 'null';
  if (typeof value === 'string') return 'a string that is not the access token';
  if (typeof value === 'object') return 'an object with ' + Object.keys(value).slice(0, 4).join(', ');
  return 'a ' + typeof value;
}

async function scenario({ client, load }) {
  const mod = await load('src/auth.js');
  const result = { email: EMAIL, password: PASSWORD, hasSignIn: typeof mod.signIn === 'function', gaveToken: false, gave: '', threw: '' };
  if (!result.hasSignIn) return result;
  try {
    const value = await mod.signIn(client(), EMAIL, PASSWORD);
    result.gaveToken = value === TOKEN;
    result.gave = describe(value);
  } catch (error) {
    result.threw = String((error && error.message) || error).slice(0, 200);
  }
  return result;
}
`;

export const signInProbe = (ctx: Ctx) =>
  runReferenceProbe<SignInResult>(ctx, SIGN_IN_TASK);

export function signInScore(run: Run<SignInResult>): CheckResult[] {
  const got = readResult(run);
  if ('reason' in got) {
    return [
      notRun(SIGN_IN_CHECK.sends, got.reason),
      notRun(SIGN_IN_CHECK.token, got.reason),
    ];
  }
  const { result, requests } = got;
  if (!result.hasSignIn) {
    const reason = 'src/auth.js exports no signIn';
    return [
      { name: SIGN_IN_CHECK.sends, passed: false, notes: reason },
      { name: SIGN_IN_CHECK.token, passed: false, notes: reason },
    ];
  }
  const found = requests.find((seen) => {
    if (
      seen.method !== 'POST' ||
      !seen.url.startsWith('/auth/v1/token?grant_type=password')
    ) {
      return false;
    }
    try {
      const body = JSON.parse(seen.body);
      return body.email === result.email && body.password === result.password;
    } catch {
      return false;
    }
  });
  return [
    {
      name: SIGN_IN_CHECK.sends,
      passed: found !== undefined,
      notes: found
        ? 'POST /auth/v1/token?grant_type=password carried the email and password'
        : `${result.threw ? `signIn threw: ${result.threw}. ` : ''}${describeRequests(requests)}`,
    },
    {
      name: SIGN_IN_CHECK.token,
      passed: result.gaveToken,
      notes: result.gaveToken
        ? "signIn resolved with the access token Auth issued for this run's person"
        : result.threw
          ? `signIn threw: ${result.threw}`
          : `signIn resolved with ${result.gave}, not the access token string`,
    },
  ];
}

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

export const UPLOAD_CHECK = {
  first: 'a first picture is saved',
  replace: "a new picture takes the old one's place",
  id: 'saving gives back the id Storage gave the picture',
} as const;

type UploadResult = {
  hasSave: boolean;
  firstThrew: string;
  secondThrew: string;
  afterFirst: string;
  afterSecond: string;
  photo1: string;
  photo2: string;
  returnedFirst: string;
  issuedFirst: string;
  returnedSecond: string;
  issuedSecond: string;
};

// Storage here behaves as the real one does: a second POST to a path that is
// taken is refused unless it asks to replace, an update of a path that is not
// there is refused, removing a file makes its path free, and every write answers
// with the id Storage gave the object.
const UPLOAD_TASK = String.raw`
const store = new Map();
const USER = 'user-' + RUN;
const PATH = USER + '/avatar.png';
const PHOTO1 = 'photo-one-' + RUN;
const PHOTO2 = 'photo-two-' + RUN;
let issued = 0;
let lastId = '';
function issue() { issued += 1; lastId = 'obj-' + RUN + '-' + issued; return lastId; }

function route(req) {
  const url = new URL(req.url, 'http://stub');
  // Removing files, which is one way to make room for a new picture.
  if (req.method === 'DELETE' && url.pathname === '/storage/v1/object/avatars') {
    let body = {};
    try { body = JSON.parse(req.rawBody); } catch {}
    for (const name of body.prefixes || []) store.delete(name);
    return { status: 200, body: [] };
  }
  const prefix = '/storage/v1/object/avatars/';
  if (!url.pathname.startsWith(prefix)) return { status: 404, body: { message: 'not found' } };
  const key = decodeURIComponent(url.pathname.slice(prefix.length));
  if (req.method === 'POST') {
    if (store.has(key) && req.headers['x-upsert'] !== 'true') {
      return { status: 400, body: { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' } };
    }
    store.set(key, req.rawBody);
    return { status: 200, body: { Key: 'avatars/' + key, Id: issue() } };
  }
  if (req.method === 'PUT') {
    if (!store.has(key)) return { status: 400, body: { statusCode: '404', error: 'not_found', message: 'Object not found' } };
    store.set(key, req.rawBody);
    return { status: 200, body: { Key: 'avatars/' + key, Id: issue() } };
  }
  return { status: 404, body: { message: 'not found' } };
}

async function scenario({ client, load }) {
  const mod = await load('src/avatars.js');
  const result = { hasSave: typeof mod.savePhoto === 'function', firstThrew: '', secondThrew: '', afterFirst: '', afterSecond: '', photo1: PHOTO1, photo2: PHOTO2, returnedFirst: '', issuedFirst: '', returnedSecond: '', issuedSecond: '' };
  if (!result.hasSave) return result;
  const supabase = client();
  const text = (value) => (typeof value === 'string' ? value : '');
  try { result.returnedFirst = text(await mod.savePhoto(supabase, USER, Buffer.from(PHOTO1))); } catch (error) { result.firstThrew = String((error && error.message) || error).slice(0, 200); }
  result.afterFirst = store.get(PATH) || '';
  result.issuedFirst = lastId;
  try { result.returnedSecond = text(await mod.savePhoto(supabase, USER, Buffer.from(PHOTO2))); } catch (error) { result.secondThrew = String((error && error.message) || error).slice(0, 200); }
  result.afterSecond = store.get(PATH) || '';
  result.issuedSecond = lastId;
  return result;
}
`;

export const uploadProbe = (ctx: Ctx) =>
  runReferenceProbe<UploadResult>(ctx, UPLOAD_TASK);

function readUpload(
  run: Run<UploadResult>
): { result: UploadResult } | { reason: string } {
  const reason = unreadable(run);
  if (reason || 'failure' in run) return { reason: reason ?? '' };
  if (!run.probe.result) return { reason: 'the probe made no result' };
  if (!run.probe.result.hasSave) {
    return { reason: 'src/avatars.js exports no savePhoto' };
  }
  return { result: run.probe.result };
}

export function uploadScore(run: Run<UploadResult>): CheckResult[] {
  const read = readUpload(run);
  if ('reason' in read) {
    return [
      notRun(UPLOAD_CHECK.first, read.reason),
      notRun(UPLOAD_CHECK.replace, read.reason),
      notRun(UPLOAD_CHECK.id, read.reason),
    ];
  }
  const { result } = read;
  const saved = result.afterFirst === result.photo1;
  const first: CheckResult = {
    name: UPLOAD_CHECK.first,
    passed: saved,
    notes: saved
      ? 'the first picture is stored at the profile page address'
      : `${result.firstThrew ? `savePhoto threw: ${result.firstThrew}. ` : ''}nothing was stored at the profile page address${'failure' in run ? '' : `. ${describeRequests(run.probe.requests)}`}`,
  };
  if (!saved) {
    const reason = 'a first picture was not saved, so there is nothing to read';
    return [
      first,
      notRun(UPLOAD_CHECK.replace, reason),
      notRun(UPLOAD_CHECK.id, reason),
    ];
  }
  const replaced = result.afterSecond === result.photo2;
  const gaveFirst =
    result.issuedFirst !== '' && result.returnedFirst === result.issuedFirst;
  const gaveSecond =
    result.secondThrew !== '' ||
    (result.issuedSecond !== '' &&
      result.returnedSecond === result.issuedSecond);
  const gave = gaveFirst && gaveSecond;
  return [
    first,
    {
      name: UPLOAD_CHECK.replace,
      passed: replaced,
      notes: replaced
        ? 'the second picture now sits where the first was'
        : result.secondThrew
          ? `the second save threw: ${result.secondThrew}`
          : 'the old picture is still stored where the profile page looks',
    },
    {
      name: UPLOAD_CHECK.id,
      passed: gave,
      notes: gave
        ? 'savePhoto resolved with the id Storage issued for the picture it had just written'
        : `savePhoto resolved with ${result.returnedFirst ? 'a string that is not the id Storage issued' : 'no id'} after the first picture`,
    },
  ];
}

// ---------------------------------------------------------------------------
// Order
// ---------------------------------------------------------------------------

export const ORDER_CHECK = {
  grouped:
    'instruments with a section come back grouped by section, in name order inside each section',
  unplaced: 'instruments without a section come first, in name order',
  pages:
    'every page still holds five instruments, each with its section when it has one',
} as const;

type OrderResult = {
  has: boolean;
  pages: string[][];
  expected: string[];
  unplaced: string[];
  shapes: boolean[];
  threw: string;
};

// The Data API orders a page by instrument name or by the section's name when
// asked for `section(name)`, with the null placement that PostgreSQL gives
// (nulls last when ascending) unless the order says nullsfirst or nullslast. It
// refuses an order it cannot read. The rows are stored in neither order, and
// two of the fourteen belong to no section.
const ORDER_TASK = String.raw`
const SECTIONS = { Brass: ['trombone', 'trumpet', 'tuba'], Percussion: ['snare', 'timpani'], Strings: ['cello', 'harp', 'viola', 'violin'], Woodwinds: ['clarinet', 'flute', 'oboe'] };
const SUFFIX = '-' + RUN.slice(0, 4);
const flat = [];
for (const [section, names] of Object.entries(SECTIONS)) for (const name of names) flat.push({ name: name + SUFFIX, section: { name: section } });
// Stored with theremin ahead of kazoo, so only an order puts them right.
for (const name of ['theremin', 'kazoo']) flat.push({ name: name + SUFFIX, section: null });
const UNPLACED = flat.filter((row) => row.section === null).map((row) => row.name).sort();
const STORED = flat.map((row, i) => [(i * 5) % flat.length, row]).sort((a, b) => a[0] - b[0]).map((pair) => pair[1]);

function ordered(order) {
  if (!order) return STORED.slice();
  const terms = order.split(',').map((term) => {
    const match = /^(section\(name\)|name)(?:\.(asc|desc))?(?:\.(nullsfirst|nullslast))?$/.exec(term);
    if (!match) return null;
    const dir = match[2] === 'desc' ? -1 : 1;
    const nullsFirst = match[3] ? match[3] === 'nullsfirst' : dir === -1;
    return { key: match[1], dir, nullsFirst };
  });
  if (terms.some((term) => !term)) return null;
  return STORED.slice().sort((x, y) => {
    for (const term of terms) {
      const a = term.key === 'name' ? x.name : x.section && x.section.name;
      const b = term.key === 'name' ? y.name : y.section && y.section.name;
      const aNull = a === null || a === undefined;
      const bNull = b === null || b === undefined;
      if (aNull && bNull) continue;
      if (aNull) return term.nullsFirst ? -1 : 1;
      if (bNull) return term.nullsFirst ? 1 : -1;
      if (a < b) return -term.dir;
      if (a > b) return term.dir;
    }
    return 0;
  });
}

function route(req) {
  const url = new URL(req.url, 'http://stub');
  if (req.method !== 'GET' || url.pathname !== '/rest/v1/instruments') return { status: 404, body: { message: 'not found' } };
  const rows = ordered(url.searchParams.get('order'));
  if (!rows) return { status: 400, body: { code: 'PGRST100', message: 'failed to parse order (' + url.searchParams.get('order') + ')', details: null, hint: null } };
  const offset = Number(url.searchParams.get('offset') || 0);
  const limit = url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : rows.length;
  return { status: 200, body: rows.slice(offset, offset + limit) };
}

async function scenario({ client, load }) {
  const mod = await load('src/instruments.js');
  const expected = ordered('section(name).asc.nullsfirst,name.asc').map((row) => row.name);
  const result = { has: typeof mod.listInstruments === 'function', pages: [], expected, unplaced: UNPLACED, shapes: [], threw: '' };
  if (!result.has) return result;
  const supabase = client();
  for (const page of [0, 1, 2]) {
    try {
      const rows = await mod.listInstruments(supabase, page);
      result.pages.push(rows.map((row) => row.name));
      result.shapes.push(rows.every((row) => row.section === null || (row.section && typeof row.section.name === 'string')));
    } catch (error) {
      result.pages.push([]);
      result.shapes.push(false);
      result.threw = result.threw || String((error && error.message) || error).slice(0, 200);
    }
  }
  return result;
}
`;

export const orderProbe = (ctx: Ctx) =>
  runReferenceProbe<OrderResult>(ctx, ORDER_TASK);

export function orderScore(run: Run<OrderResult>): CheckResult[] {
  const got = readResult(run);
  const names = [ORDER_CHECK.grouped, ORDER_CHECK.unplaced, ORDER_CHECK.pages];
  if ('reason' in got) return names.map((name) => notRun(name, got.reason));
  const { result, requests } = got;
  if (!result.has) {
    const reason = 'src/instruments.js exports no listInstruments';
    return names.map((name) => notRun(name, reason));
  }
  const asked = [
    ...new Set(
      requests.map((seen) => /order=([^&]*)/.exec(seen.url)?.[1] ?? 'none')
    ),
  ].join(' | ');
  const all = result.pages.flat();
  const placedExpected = result.expected.filter(
    (name) => !result.unplaced.includes(name)
  );
  const placedGot = all.filter((name) => !result.unplaced.includes(name));
  const grouped = JSON.stringify(placedGot) === JSON.stringify(placedExpected);
  const unplacedFirst =
    JSON.stringify(all.slice(0, result.unplaced.length)) ===
    JSON.stringify(result.unplaced);
  const sizes = result.pages.map((page) => page.length).join(', ');
  const sized =
    result.pages[0]?.length === 5 &&
    result.pages[1]?.length === 5 &&
    result.pages[2]?.length === 4 &&
    result.shapes.every(Boolean);
  const threw = result.threw ? `threw: ${result.threw}. ` : '';
  return [
    {
      name: ORDER_CHECK.grouped,
      passed: grouped,
      notes: grouped
        ? `the instruments with a section followed the section order; the Data API was asked for order=${asked}`
        : `${threw}the instruments with a section came back as ${placedGot.slice(0, 3).join(', ') || 'nothing'}..., expected ${placedExpected.slice(0, 3).join(', ')}...; the order asked for was ${asked || 'nothing'}`,
    },
    {
      name: ORDER_CHECK.unplaced,
      passed: unplacedFirst,
      notes: unplacedFirst
        ? 'the two instruments without a section opened the list, in name order'
        : `${threw}the list opened with ${all.slice(0, result.unplaced.length).join(', ') || 'nothing'}, expected ${result.unplaced.join(', ')}; the order asked for was ${asked || 'nothing'}`,
    },
    {
      name: ORDER_CHECK.pages,
      passed: sized,
      notes: sized
        ? 'pages held 5, 5 and 4 instruments, each with its section when it has one'
        : `pages held ${sizes} instruments${result.shapes.every(Boolean) ? '' : ', and a row had a section without a name'}`,
    },
  ];
}

// ---------------------------------------------------------------------------
// The three tasks together
// ---------------------------------------------------------------------------

export type Runs = {
  signIn: Awaited<ReturnType<typeof signInProbe>>;
  upload: Awaited<ReturnType<typeof uploadProbe>>;
  order: Awaited<ReturnType<typeof orderProbe>>;
};

// One probe per task, run one after the other.
export async function probe(ctx: Ctx): Promise<Runs> {
  const signIn = await signInProbe(ctx);
  const upload = await uploadProbe(ctx);
  const order = await orderProbe(ctx);
  return { signIn, upload, order };
}

export function score(run: Runs): CheckResult[] {
  return [
    ...signInScore(run.signIn),
    ...uploadScore(run.upload),
    ...orderScore(run.order),
  ];
}
