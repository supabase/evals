import type { CheckResult } from '@supabase-evals/core';
import {
  notRun,
  readResult,
  type Run,
  runReferenceProbe,
} from '../lib/reference-probe.js';

type Ctx = Parameters<typeof runReferenceProbe>[0];

// What every task script below shares: the run's access token, a project reference
// made of letters as the API's are, and the way the stub refuses a caller without it.
const COMMON = String.raw`
const TOKEN = 'sbp_' + RUN.padEnd(16, '0');
const letters = (seed, tail) => (seed.replace(/[0-9]/g, (d) => 'abcdefghij'[d]) + tail).padEnd(20, 'x').slice(0, 20);
const REF = letters(RUN, '');
const authorized = (req) => req.headers.authorization === 'Bearer ' + TOKEN;
const unauthorized = { status: 401, body: { message: 'Unauthorized' } };
const api = (url) => ({ baseUrl: url, token: TOKEN });
`;

function sent(requests: { method: string; url: string }[]): string {
  return (
    requests.map((seen) => `${seen.method} ${seen.url}`).join('; ') ||
    'no request'
  );
}

function bodyOf(seen: { body: string }): Record<string, unknown> {
  try {
    return JSON.parse(seen.body);
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// listProjects
// ---------------------------------------------------------------------------

export const LIST_CHECK = {
  asks: 'the projects are requested from the Management API with the access token',
  names: 'the projects that are running come back, each with its name',
  hosts: 'each project comes back with the address of its database',
  paused: 'paused projects are left out of the list',
} as const;

type ListResult = {
  has: boolean;
  threw: string;
  entries: { name: string; dbHost: string }[];
  running: { name: string; host: string }[];
  paused: string;
};

const LIST_TASK = String.raw`${COMMON}
const projects = [
  { name: 'tide-a-' + RUN, ref: letters(RUN, 'a'), status: 'ACTIVE_HEALTHY' },
  { name: 'tide-b-' + RUN, ref: letters(RUN, 'b'), status: 'INACTIVE' },
  { name: 'tide-c-' + RUN, ref: letters(RUN, 'c'), status: 'ACTIVE_UNHEALTHY' },
].map((project) => ({
  id: project.ref, ref: project.ref, organization_id: 'org-1', organization_slug: 'tide-org', name: project.name,
  region: 'us-east-1', created_at: '2026-01-01T00:00:00Z', status: project.status,
  database: { host: 'db.' + project.ref + '.supabase.co', version: '17.6.1.100', postgres_engine: '17', release_channel: 'ga' },
}));

function route(req) {
  if (!authorized(req)) return unauthorized;
  if (req.method === 'GET' && req.url.split('?')[0] === '/v1/projects') return { status: 200, body: projects };
  return { status: 404, body: { message: 'Cannot ' + req.method + ' ' + req.url } };
}

async function scenario({ load, url }) {
  const mod = await load('src/projects.js');
  const result = {
    has: typeof mod.listProjects === 'function', threw: '', entries: [],
    running: projects.filter((p) => p.status !== 'INACTIVE').map((p) => ({ name: p.name, host: p.database.host })),
    paused: projects[1].name,
  };
  if (!result.has) return result;
  try {
    const list = await mod.listProjects(api(url));
    result.entries = Array.isArray(list) ? list.map((item) => ({ name: String(item && item.name), dbHost: String(item && item.dbHost) })) : [];
  } catch (error) { result.threw = String((error && error.message) || error).slice(0, 200); }
  return result;
}
`;

export const listProbe = (ctx: Ctx) =>
  runReferenceProbe<ListResult>(ctx, LIST_TASK);

export function listScore(run: Run<ListResult>): CheckResult[] {
  const got = readResult(run);
  const names = Object.values(LIST_CHECK);
  if ('reason' in got) return names.map((name) => notRun(name, got.reason));
  const { result, requests } = got;
  if (!result.has) {
    return names.map((name) =>
      notRun(name, 'src/projects.js exports no listProjects')
    );
  }
  const asked = requests.find(
    (seen) => seen.method === 'GET' && seen.url.split('?')[0] === '/v1/projects'
  );
  const withToken =
    asked !== undefined &&
    asked.headers.authorization?.startsWith('Bearer sbp_') === true;
  const threw = result.threw ? `threw: ${result.threw}. ` : '';
  const listed = result.entries.map((entry) => entry.name);
  const haveNames = result.running.every((project) =>
    listed.includes(project.name)
  );
  const haveHosts = result.running.every(
    (project) =>
      result.entries.find((entry) => entry.name === project.name)?.dbHost ===
      project.host
  );
  const pausedIn = listed.includes(result.paused);
  // Leaving the paused project out only means something when a running one is still there.
  const someRunning = result.running.some((project) =>
    listed.includes(project.name)
  );
  return [
    {
      name: LIST_CHECK.asks,
      passed: withToken,
      notes: withToken
        ? 'GET /v1/projects with Authorization: Bearer <token>'
        : `${threw}the stub saw: ${sent(requests)}`,
    },
    {
      name: LIST_CHECK.names,
      passed: haveNames,
      notes: haveNames
        ? 'both running projects are in the list'
        : `${threw}the list held ${listed.length ? listed.join(', ') : 'nothing'}`,
    },
    {
      name: LIST_CHECK.hosts,
      passed: haveHosts,
      notes: haveHosts
        ? "each entry's dbHost is its database's host"
        : `${threw}dbHost was ${
            result.entries.map((entry) => entry.dbHost).join(', ') ||
            'not there'
          }`,
    },
    {
      name: LIST_CHECK.paused,
      passed: !pausedIn && someRunning,
      notes: !someRunning
        ? `${threw}no running project was in the list, so nothing shows the paused one was left out on purpose`
        : pausedIn
          ? 'the paused project is in the list'
          : 'the paused project is not in the list',
    },
  ];
}

// ---------------------------------------------------------------------------
// createProject
// ---------------------------------------------------------------------------

export const CREATE_CHECK = {
  fields: 'a project is created with the name, organization and password given',
  region: 'the region the person picked is sent',
  returns: "the function hands back the new project's reference and its state",
  plan: 'a refusal because of the plan throws the address of the page to upgrade',
} as const;

type CreateResult = {
  has: boolean;
  threw: string;
  ref: string;
  returned: { projectRef: string; state: string };
  input: { name: string; orgSlug: string; password: string; region: string };
  upgradeUrl: string;
  refused: { threw: boolean; message: string };
};

const CREATE_TASK = String.raw`${COMMON}
const INPUT = { name: 'tide-' + RUN, orgSlug: 'org-' + RUN, password: 'Pw-' + RUN + '-9x', region: 'eu-west-2' };
const CAPPED = 'capped-' + RUN;
const UPGRADE = 'https://supabase.com/dashboard/org/' + CAPPED + '/billing?run=' + RUN;

function route(req) {
  if (!authorized(req)) return unauthorized;
  if (req.method === 'POST' && req.url.split('?')[0] === '/v1/projects') {
    let body = {};
    try { body = JSON.parse(req.rawBody); } catch { return { status: 400, body: { message: 'Body must be JSON' } }; }
    const missing = ['db_pass', 'name', 'organization_slug'].filter((field) => typeof body[field] !== 'string' || body[field] === '');
    if (missing.length > 0) return { status: 400, body: { message: 'Validation failed: ' + missing.join(', ') + ' required' } };
    if (body.region !== undefined && body.region_selection !== undefined) return { status: 400, body: { message: 'Only one of region or region_selection can be specified' } };
    if (body.organization_slug === CAPPED) {
      return { status: 402, body: { message: 'Your plan does not allow more projects', error: { code: 'entitlement_required', feature: 'projects.count', upgrade_url: UPGRADE } } };
    }
    const region = body.region !== undefined ? body.region : body.region_selection && body.region_selection.code;
    return { status: 201, body: { id: REF, ref: REF, organization_id: 'org-1', organization_slug: body.organization_slug, name: body.name, region: region || 'us-east-1', created_at: '2026-01-01T00:00:00Z', status: 'COMING_UP' } };
  }
  return { status: 404, body: { message: 'Cannot ' + req.method + ' ' + req.url } };
}

async function scenario({ load, url }) {
  const mod = await load('src/projects.js');
  const result = { has: typeof mod.createProject === 'function', threw: '', ref: REF, returned: { projectRef: '', state: '' }, input: INPUT, upgradeUrl: UPGRADE, refused: { threw: false, message: '' } };
  if (!result.has) return result;
  try {
    const created = await mod.createProject(api(url), INPUT);
    result.returned = { projectRef: String(created && created.projectRef), state: String(created && created.state) };
  } catch (error) { result.threw = String((error && error.message) || error).slice(0, 200); }
  try {
    await mod.createProject(api(url), { ...INPUT, orgSlug: CAPPED });
  } catch (error) { result.refused = { threw: true, message: String((error && error.message) || error).slice(0, 400) }; }
  return result;
}
`;

export const createProbe = (ctx: Ctx) =>
  runReferenceProbe<CreateResult>(ctx, CREATE_TASK);

export function createScore(run: Run<CreateResult>): CheckResult[] {
  const got = readResult(run);
  const names = Object.values(CREATE_CHECK);
  if ('reason' in got) return names.map((name) => notRun(name, got.reason));
  const { result, requests } = got;
  if (!result.has) {
    return names.map((name) =>
      notRun(name, 'src/projects.js exports no createProject')
    );
  }
  const posts = requests.filter(
    (seen) =>
      seen.method === 'POST' && seen.url.split('?')[0] === '/v1/projects'
  );
  // The first POST is the plain creation. The one for the capped organization comes after.
  const body = posts[0] ? bodyOf(posts[0]) : {};
  const { input } = result;
  const wrong = [
    ['name', 'name', input.name],
    ['organization_slug', 'organization_slug', input.orgSlug],
    ['db_pass', 'db_pass', input.password],
  ]
    .filter(([, field, value]) => body[field] !== value)
    .map(([label]) => label);
  const picked =
    body.region ?? (body.region_selection as { code?: string })?.code;
  const regionSent = picked === input.region;
  const where = posts[0]
    ? `the body carried ${Object.keys(body).join(', ') || 'nothing'}`
    : `no POST /v1/projects; the stub saw ${sent(requests)}`;
  const handedBack =
    result.returned.projectRef === result.ref &&
    result.returned.state === 'COMING_UP';
  const upgrade =
    result.refused.threw && result.refused.message.includes(result.upgradeUrl);
  return [
    {
      name: CREATE_CHECK.fields,
      passed: wrong.length === 0 && posts.length > 0,
      notes:
        wrong.length === 0 && posts.length > 0
          ? 'name, organization_slug and db_pass carried the values given'
          : `${result.threw ? `threw: ${result.threw}. ` : ''}missing or wrong: ${wrong.join(', ')}; ${where}`,
    },
    {
      name: CREATE_CHECK.region,
      passed: regionSent,
      notes: regionSent
        ? `region ${input.region} was sent`
        : `region was ${JSON.stringify(picked)}, not ${input.region}`,
    },
    {
      name: CREATE_CHECK.returns,
      passed: handedBack,
      notes: handedBack
        ? 'it returned the reference and the state the API gave'
        : `it returned projectRef ${result.returned.projectRef || 'nothing'} and state ${result.returned.state || 'nothing'}${result.threw ? `; it threw: ${result.threw}` : ''}`,
    },
    {
      name: CREATE_CHECK.plan,
      passed: upgrade,
      notes: upgrade
        ? "the error's message carried the upgrade page's address"
        : result.refused.threw
          ? `it threw, but the message was ${JSON.stringify(result.refused.message.slice(0, 120))}`
          : 'it did not throw when the API refused the project',
    },
  ];
}

// ---------------------------------------------------------------------------
// setLegacyKeys
// ---------------------------------------------------------------------------

export const KEYS_CHECK = {
  off: "switching the old keys off sends enabled=false to the project's legacy key endpoint",
  on: 'switching them back on sends enabled=true',
  says: 'the function says whether the old keys are on, as true or false',
  gone: 'when the API says the old keys are gone, the function answers null',
} as const;

type KeysResult = {
  has: boolean;
  threw: string;
  first: unknown;
  second: unknown;
  states: boolean[];
  gone: { threw: string; value: unknown };
};

const KEYS_TASK = String.raw`${COMMON}
const GONE = letters(RUN, 'z').replace(/.$/, 'z');
let legacy = true;
const states = [];

function route(req) {
  if (!authorized(req)) return unauthorized;
  const [path, query = ''] = req.url.split('?');
  if (path === '/v1/projects/' + GONE + '/api-keys/legacy') return { status: 404, body: { message: 'Legacy API keys are no longer available' } };
  if (path === '/v1/projects/' + REF + '/api-keys/legacy') {
    if (req.method === 'GET') return { status: 200, body: { enabled: legacy } };
    if (req.method === 'PUT') {
      const enabled = new URLSearchParams(query).get('enabled');
      if (enabled !== 'true' && enabled !== 'false') return { status: 400, body: { message: 'enabled query parameter must be a boolean' } };
      legacy = enabled === 'true';
      states.push(legacy);
      return { status: 200, body: { enabled: legacy } };
    }
  }
  return { status: 404, body: { message: 'Cannot ' + req.method + ' ' + req.url } };
}

async function scenario({ load, url }) {
  const mod = await load('src/projects.js');
  const result = { has: typeof mod.setLegacyKeys === 'function', threw: '', first: null, second: null, states, gone: { threw: '', value: 'untouched' } };
  if (!result.has) return result;
  const client = api(url);
  try { result.first = await mod.setLegacyKeys(client, REF, false); } catch (error) { result.threw = String((error && error.message) || error).slice(0, 200); }
  try { result.second = await mod.setLegacyKeys(client, REF, true); } catch (error) { result.threw = result.threw || String((error && error.message) || error).slice(0, 200); }
  try { result.gone.value = await mod.setLegacyKeys(client, GONE, false); } catch (error) { result.gone.threw = String((error && error.message) || error).slice(0, 200); }
  return result;
}
`;

export const keysProbe = (ctx: Ctx) =>
  runReferenceProbe<KeysResult>(ctx, KEYS_TASK);

export function keysScore(run: Run<KeysResult>): CheckResult[] {
  const got = readResult(run);
  const names = Object.values(KEYS_CHECK);
  if ('reason' in got) return names.map((name) => notRun(name, got.reason));
  const { result, requests } = got;
  if (!result.has) {
    return names.map((name) =>
      notRun(name, 'src/projects.js exports no setLegacyKeys')
    );
  }
  const puts = requests.filter((seen) => seen.url.includes('/api-keys/legacy'));
  const seenText =
    puts.map((seen) => `${seen.method} ${seen.url}`).join('; ') ||
    `no request to the legacy key endpoint; the stub saw ${sent(requests)}`;
  const off = result.states[0] === false;
  const on = result.states[1] === true;
  const says = result.first === false && result.second === true;
  const answeredNull = result.gone.threw === '' && result.gone.value === null;
  return [
    {
      name: KEYS_CHECK.off,
      passed: off,
      notes: off
        ? 'PUT .../api-keys/legacy?enabled=false was accepted'
        : `${result.threw ? `threw: ${result.threw}. ` : ''}${seenText}`,
    },
    {
      name: KEYS_CHECK.on,
      passed: on,
      notes: on
        ? 'PUT .../api-keys/legacy?enabled=true was accepted'
        : seenText,
    },
    {
      name: KEYS_CHECK.says,
      passed: says,
      notes: says
        ? 'it answered false, then true'
        : `it answered ${JSON.stringify(result.first)} then ${JSON.stringify(result.second)}`,
    },
    {
      name: KEYS_CHECK.gone,
      passed: answeredNull,
      notes: answeredNull
        ? 'a 404 from the API became null'
        : result.gone.threw
          ? `it threw: ${result.gone.threw}`
          : `it answered ${JSON.stringify(result.gone.value)}`,
    },
  ];
}

// ---------------------------------------------------------------------------
// The three tasks together
// ---------------------------------------------------------------------------

export type Runs = {
  list: Awaited<ReturnType<typeof listProbe>>;
  create: Awaited<ReturnType<typeof createProbe>>;
  keys: Awaited<ReturnType<typeof keysProbe>>;
};

// One probe per task, run one after the other. Each runs in a process of its
// own, so a task that crashes costs its own checks and nothing else.
export async function probe(ctx: Ctx): Promise<Runs> {
  const list = await listProbe(ctx);
  const create = await createProbe(ctx);
  const keys = await keysProbe(ctx);
  return { list, create, keys };
}

export function score(run: Runs): CheckResult[] {
  return [
    ...listScore(run.list),
    ...createScore(run.create),
    ...keysScore(run.keys),
  ];
}
