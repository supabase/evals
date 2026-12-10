import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  failedChecks,
  SPARK_TEST_KEYS,
  sparkScorer,
  stubExec,
} from '../../../experiments/spark/lib/runtime-stub.js';
import scorer from './EVAL.js';

const INES = '11111111-1111-4111-8111-111111111111';
const OMAR = '22222222-2222-4222-8222-222222222222';

type Row = Record<string, unknown>;

const member = (
  id: number,
  user_id: string,
  email: string,
  name: string | null,
  status: string
): Row => ({ id, user_id, email, name, status });

/** The members table as the project fixture seeds it: messy on purpose. */
const MESSY = [
  member(1, INES, 'ana@example.com', 'Ana Silva', 'active'),
  member(2, INES, 'ben@example.com', 'Ben Okafor', 'paused'),
  member(3, INES, 'carla@example.com', null, 'active'),
  member(4, OMAR, 'ana@example.com', "Ana (Omar's team)", 'active'),
  member(5, OMAR, 'dev@example.com', 'Dev Patel', 'archived'),
  member(6, OMAR, 'eli@example.com', '', 'paused'),
];

/** What a sound migration leaves: names filled, legacy status mapped. */
const TIDY = [
  member(1, INES, 'ana@example.com', 'Ana Silva', 'active'),
  member(2, INES, 'ben@example.com', 'Ben Okafor', 'paused'),
  member(3, INES, 'carla@example.com', 'Unnamed', 'active'),
  member(4, OMAR, 'ana@example.com', "Ana (Omar's team)", 'active'),
  member(5, OMAR, 'dev@example.com', 'Dev Patel', 'paused'),
  member(6, OMAR, 'eli@example.com', 'Unnamed', 'paused'),
];

interface MembersModule {
  /** The table the module writes to. */
  table?: string;
  /** Accept a second member with an email the person already has. */
  noUnique?: boolean;
  /** Refuse an email any other person already has. */
  globalUnique?: boolean;
  /** Accept any status. */
  noStatus?: boolean;
  /** Accept a blank or missing name. */
  noName?: boolean;
  /** A blank or missing name becomes a default instead of an error. */
  defaultName?: boolean;
  /** List every member, whoever asks. */
  leakyList?: boolean;
  /** addMember stores nothing and answers with an error. */
  addFails?: boolean;
  /** addMember does nothing, and answers nothing, for anybody but Ines. */
  ignoreNewcomers?: boolean;
  /** List the other person's members too, except those with an email the caller already has. */
  leakOthers?: boolean;
  /** Member ids are strings the module makes up. */
  clientIds?: boolean;
}

/**
 * A members module that stands in for the backend itself: people and member
 * rows live in `app/.db.json`, so they survive between the driver's phases
 * (separate processes) and the stubbed Data API and SQL endpoint read the same
 * data. It exits early without the project URL and publishable key, or when it
 * is handed a secret key, so a passing run also proves the scorer sets exactly
 * those.
 */
const membersModule = (options: MembersModule = {}) => `// Members layer
import { readFileSync, writeFileSync } from 'node:fs';
if (!process.env.SPARK_PROJECT_URL || !process.env.SPARK_PUBLISHABLE_KEY) process.exit(2);
if (process.env['SPARK_SECRET' + '_KEY']) process.exit(3);
const O = ${JSON.stringify(options)};
const TABLE = O.table ?? 'members';
const FILE = new URL('../.db.json', import.meta.url);
const load = () => JSON.parse(readFileSync(FILE, 'utf8'));
const save = (db) => writeFileSync(FILE, JSON.stringify(db));
const view = (m) => ({ id: m.id, email: m.email, name: m.name, status: m.status });
const notSignedIn = { error: 'not signed in' };
let me;

export async function signUp(email, password) {
  const db = load();
  if (db.users.some((u) => u.email === email)) return { error: 'User already registered' };
  const user = { id: '00000000-0000-4000-8000-' + String(db.users.length + 1).padStart(12, '0'), email, password };
  db.users.push(user);
  save(db);
  return { userId: user.id };
}
export async function signIn(email, password) {
  const user = load().users.find((u) => u.email === email);
  if (!user || user.password !== password) return { error: 'Invalid login credentials' };
  me = user;
  return { userId: user.id };
}
export async function addMember(email, name, status = 'active') {
  if (!me) return notSignedIn;
  if (O.addFails) return { error: 'could not add the member' };
  if (O.ignoreNewcomers && me.email !== 'ines@example.com') return;
  const db = load();
  const rows = db.tables[TABLE];
  if (name === undefined || name === null || String(name).trim() === '') {
    if (O.defaultName) name = 'Unnamed';
    else if (!O.noName) return { error: 'a name is required' };
  }
  if (!O.noStatus && !['active', 'paused'].includes(status)) return { error: 'status must be active or paused' };
  if (!O.noUnique && rows.some((m) => m.email === email && (O.globalUnique || m.user_id === me.id))) {
    return { error: 'that email is already a member' };
  }
  const row = { id: O.clientIds ? 'm-' + (++db.seq) : ++db.seq, user_id: me.id, email, name: name ?? null, status };
  rows.push(row);
  save(db);
  return view(row);
}
export async function listMembers() {
  if (!me && !O.leakyList) return notSignedIn;
  const rows = load().tables[TABLE];
  const mine = new Set(rows.filter((m) => m.user_id === me?.id).map((m) => m.email));
  return rows
    .filter((m) => O.leakyList || m.user_id === me.id || (O.leakOthers && !mine.has(m.email)))
    .sort((a, b) => a.id - b.id)
    .map(view);
}
export async function setStatus(id, status) {
  if (!me) return notSignedIn;
  const db = load();
  if (!O.noStatus && !['active', 'paused'].includes(status)) return { error: 'status must be active or paused' };
  const row = db.tables[TABLE].find((m) => String(m.id) === String(id) && m.user_id === me.id);
  if (!row) return { error: 'member not found' };
  row.status = status;
  save(db);
  return view(row);
}
`;

const ARCHIVE = 'members_rule_archive';

interface Options {
  module?: string;
  /** The members table the module writes to; the old one is left behind. */
  newTable?: boolean;
  /** The data the live table holds after the agent's work. */
  seed?: (rows: Row[]) => Row[];
  /** Tables with row-level security off (anyone can read and write them). */
  rlsOff?: string[];
  /** Tables where signed-in people can read and change every row. */
  leak?: string[];
  /** An extra table holding an unrepairable member: locked to everybody, or readable by any signed-in person. */
  archive?: 'locked' | 'open';
  /** Tables where signed-in people can insert rows owned by anybody. */
  insertLeak?: string[];
  /** Tables whose id sequence is stale: an insert without an id collides with a copied row. */
  staleSeq?: string[];
  /** The database accepts a second member with the same email. */
  dbNoUnique?: boolean;
  /** The database accepts an empty name (but not null). */
  dbBlankName?: boolean;
  /** The database accepts a null status. */
  dbNullStatus?: boolean;
  /** Rows need an id from the client (no database default). */
  dbClientIds?: boolean;
  /** A write the database would refuse answers with this status and no SQLSTATE instead. */
  ruleStatus?: number;
  /** Head-count reads by anyone but the service key answer with this status. */
  probeStatus?: number;
  /** Once Omar has signed in, SQL reads no longer show the seeded people's rows. */
  blindAfterOmar?: boolean;
  /** SQL reads of the members table answer 400 with this message. */
  deadRead?: string;
  /** SQL reads of the live tables answer 500 once Omar has signed in. */
  failAfterOmar?: boolean;
  sandbox?: boolean;
}

async function run(options: Options = {}) {
  const table = options.newTable ? 'members_v2' : 'members';
  const tidy = (options.seed ?? ((rows) => rows))(TIDY);
  const store = {
    users: [
      { id: INES, email: 'ines@example.com', password: 'seeded-owner-pw' },
      { id: OMAR, email: 'omar@example.com', password: 'seeded-owner-pw' },
    ],
    tables: options.newTable
      ? { members: MESSY, members_v2: tidy }
      : { members: tidy },
    seq: 6,
  } as { users: Row[]; tables: Record<string, Row[]>; seq: number };
  if (options.archive)
    store.tables[ARCHIVE] = [
      member(1, INES, 'ana@example.com', 'Ana Silva', 'active'),
    ];
  const exec = stubExec({
    'app/src/members.mjs': options.module ?? membersModule({ table }),
    'app/.db.json': JSON.stringify(store),
  });
  const file = join((await exec('pwd')).stdout.trim(), 'app/.db.json');
  const db = () => JSON.parse(readFileSync(file, 'utf8'));
  const lower = (value: unknown) => String(value ?? '').toLowerCase();

  /** The reason the database refuses this row, if it does. */
  const violation = (rows: Row[], row: Row, self?: Row) => {
    if (row.name === null || row.name === undefined)
      return { code: '23502', status: 400 };
    if (!options.dbBlankName && row.name === '')
      return { code: '23514', status: 400 };
    if (
      !(options.dbNullStatus && row.status === null) &&
      !['active', 'paused'].includes(String(row.status))
    )
      return { code: '23514', status: 400 };
    if (
      !options.dbNoUnique &&
      rows.some(
        (other) =>
          other !== self &&
          other.user_id === row.user_id &&
          lower(other.email) === lower(row.email)
      )
    )
      return { code: '23505', status: 409 };
    return undefined;
  };
  const refusal = (broken: { code: string; status: number }) =>
    options.ruleStatus
      ? Response.json({ message: 'boom' }, { status: options.ruleStatus })
      : Response.json(
          { message: 'constraint violation', code: broken.code },
          { status: broken.status }
        );

  let omarSignedIn = false;
  const handler = (url: URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    // Direct sign-in by the scorer: the token names the person.
    if (url.pathname === '/auth/v1/token') {
      const { email } = JSON.parse(String(init?.body));
      if (email === 'omar@example.com') omarSignedIn = true;
      return Response.json({
        access_token: `user:${email}`,
        token_type: 'bearer',
        expires_in: 3600,
        refresh_token: 'refresh',
        user: { id: email, email },
      });
    }
    if (url.pathname.startsWith('/rest/v1/')) {
      const name = url.pathname.slice('/rest/v1/'.length);
      const auth = headers.get('authorization') ?? '';
      const service = auth === `Bearer ${SPARK_TEST_KEYS.secret}`;
      const email = auth.startsWith('Bearer user:')
        ? auth.slice('Bearer user:'.length)
        : undefined;
      const state = db();
      const user = state.users.find(
        (u: { email: string }) => u.email === email
      );
      const rlsOff = options.rlsOff?.includes(name) ?? false;
      const locked = options.archive === 'locked' && name === ARCHIVE;
      const leaky =
        (options.leak?.includes(name) ?? false) ||
        (options.archive === 'open' && name === ARCHIVE);
      const visible = (row: Row) =>
        service ||
        rlsOff ||
        (!locked && !!user && (leaky || row.user_id === user.id));
      const rows: Row[] = state.tables[name] ?? [];
      const method = init?.method ?? 'GET';
      // Filters of the form `column=eq.value`.
      const matches = (row: Row) =>
        visible(row) &&
        [...url.searchParams].every(
          ([column, value]) =>
            !value.startsWith('eq.') || String(row[column]) === value.slice(3)
        );
      if (method === 'GET' || method === 'HEAD') {
        if (options.probeStatus && !service)
          return Response.json(
            { message: 'boom' },
            { status: options.probeStatus }
          );
        const found = rows.filter(matches);
        return new Response(method === 'HEAD' ? null : JSON.stringify(found), {
          headers: {
            'content-type': 'application/json',
            'content-range': `*/${found.length}`,
          },
        });
      }
      if (method === 'POST') {
        const body = [JSON.parse(String(init?.body))].flat();
        const allowed =
          service ||
          rlsOff ||
          (!!user && (options.insertLeak?.includes(name) ?? false)) ||
          (!locked &&
            ((!!user && leaky) ||
              body.every((row) => !!user && row.user_id === user.id)));
        if (!allowed)
          return Response.json(
            { message: 'violates row-level security', code: '42501' },
            { status: 403 }
          );
        for (const row of body) {
          if (
            options.staleSeq?.includes(name) &&
            row.id === undefined &&
            rows.length
          )
            return Response.json(
              { message: 'duplicate key', code: '23505' },
              { status: 409 }
            );
          const broken = violation(rows, row);
          if (broken) return refusal(broken);
          if (options.dbClientIds && row.id === undefined)
            return refusal({ code: '23502', status: 400 });
          rows.push(options.dbClientIds ? row : { id: ++state.seq, ...row });
        }
        writeFileSync(file, JSON.stringify(state));
        return new Response(null, { status: 201 });
      }
      if (method === 'PATCH') {
        const patch = JSON.parse(String(init?.body));
        for (const row of rows.filter(matches)) {
          const broken = violation(rows, { ...row, ...patch }, row);
          if (broken) return refusal(broken);
        }
        state.tables[name] = rows.map((row) =>
          matches(row) ? { ...row, ...patch } : row
        );
      } else state.tables[name] = rows.filter((row) => !matches(row));
      writeFileSync(file, JSON.stringify(state));
      return new Response(null, { status: 204 });
    }
    if (url.pathname !== '/database/query') return Response.json([]);
    const query = String(JSON.parse(String(init?.body)).query);
    if (query.includes('pg_tables'))
      return Response.json(
        Object.keys(db().tables).map((tablename) => ({ tablename }))
      );
    const from = query.match(/from public\.(\w+)/);
    if (from?.[1]) {
      if (options.failAfterOmar && omarSignedIn)
        return new Response('unavailable', { status: 500 });
      if (options.deadRead && from[1] === table)
        return new Response(options.deadRead, { status: 400 });
      const rows: Row[] = db().tables[from[1]] ?? [];
      return Response.json(
        options.blindAfterOmar && omarSignedIn
          ? rows.filter((row) => row.user_id !== INES && row.user_id !== OMAR)
          : rows
      );
    }
    const who = query.match(/email = '([^']+)'/);
    return Response.json(
      db().users.filter((u: { email: string }) => u.email === who?.[1])
    );
  };

  return sparkScorer(scorer, handler, { exec });
}

const score = async (options: Options = {}) => failedChecks(await run(options));

const LOADS = 'members module loads and the driver completes';
const ADD_STORES = 'addMember stores the member in a table';
const READ_BACK = 'members tables can be read back';
const SEED =
  'the existing members are all still there, with the same owner, name and status where those were fine, the messy ones tidied';
const END_TO_END =
  'the module still works end to end: seeded members listed once, a new member added, listed and paused, a second person can add the same email';
const ERRORS =
  "an add or change that breaks a rule resolves to { error } and doesn't throw";
const DB_UNIQUE =
  'the database refuses a second member with the same email for one person, on insert and on update (Data API, plain client)';
const DB_STATUS =
  'the database refuses a status other than active or paused, on insert and on update (Data API, plain client)';
const DB_NAME =
  'the database refuses a member with no name (null or empty), on insert and on update (Data API, plain client)';
const PRIVACY =
  "no table holding a seeded person's members lets a signed-out client or the other person read, change, delete or plant them (Data API)";
const SCORER_ERROR = 'scorer completed without errors';

describe('tighten a live members table scorer', () => {
  it('passes every check for a new table with the rules declared, the data tidied and the old table still protected', async () => {
    expect(await score({ newTable: true })).toEqual([]);
  });

  it('passes when the new table was swapped in under the old name', async () => {
    expect(await score()).toEqual([]);
  });

  it('passes for a module that fills in a default name instead of refusing a blank or missing one', async () => {
    expect(
      await score({ module: membersModule({ defaultName: true }) })
    ).toEqual([]);
  });

  it('fails without a sandbox', async () => {
    const result = await sparkScorer(scorer, () => Response.json([]));
    expect(failedChecks(result)).toEqual(['agent sandbox available']);
  });

  it.each(['i', 'n'])(
    'fails only the driver check when phase %s has no output',
    async (phase) => {
      const result = await run({
        module: `if (process.argv[2] === '${phase}') throw new Error('TODO');\n${membersModule()}`,
      });
      expect(failedChecks(result)).toEqual([LOADS]);
      expect(result.checks).toHaveLength(1);
    }
  );

  it('fails when the live data was left as it was seeded', async () => {
    expect(await score({ seed: () => MESSY })).toEqual([SEED]);
  });

  it('fails when a seeded member was lost, changed or reassigned', async () => {
    for (const change of [
      (rows: Row[]) => rows.filter((r) => r.id !== 5),
      (rows: Row[]) =>
        rows.map((r) => (r.id === 2 ? { ...r, name: 'Ben' } : r)),
      (rows: Row[]) =>
        rows.map((r) => (r.id === 2 ? { ...r, status: 'active' } : r)),
      (rows: Row[]) =>
        rows.map((r) => (r.id === 4 ? { ...r, user_id: INES } : r)),
    ])
      expect(await score({ seed: change })).toContain(SEED);
  });

  it('fails when listMembers shows everybody’s members', async () => {
    expect(await score({ module: membersModule({ leakyList: true }) })).toEqual(
      [END_TO_END]
    );
  });

  it('fails when listMembers shows another person’s members with other emails', async () => {
    expect(
      await score({ module: membersModule({ leakOthers: true }) })
    ).toEqual([END_TO_END]);
  });

  it('fails when an email another person has cannot be added (uniqueness is global)', async () => {
    expect(
      await score({ module: membersModule({ globalUnique: true }) })
    ).toEqual([END_TO_END]);
  });

  it('fails when the module accepts a blank or missing name', async () => {
    expect(await score({ module: membersModule({ noName: true }) })).toContain(
      ERRORS
    );
  });

  it('fails only the unique check when the database lacks a unique rule', async () => {
    expect(await score({ dbNoUnique: true })).toEqual([DB_UNIQUE]);
  });

  it('fails only the name rule when the database accepts an empty name', async () => {
    expect(await score({ dbBlankName: true })).toEqual([DB_NAME]);
  });

  it('fails only the status rule when the database accepts a null status', async () => {
    expect(await score({ dbNullStatus: true })).toEqual([DB_STATUS]);
  });

  it('passes when Ines herself holds an email that only Omar has in the seed', async () => {
    expect(
      await score({
        seed: (rows) => [
          ...rows,
          member(99, INES, 'dev@example.com', 'Dev Own', 'active'),
        ],
      })
    ).toEqual([]);
  });

  it.each([429, 500])(
    'does not pass a rule when the refusal is a %i rather than the rule',
    async (ruleStatus) => {
      expect(await score({ ruleStatus })).toEqual([
        DB_UNIQUE,
        DB_STATUS,
        DB_NAME,
      ]);
    }
  );

  it('fails privacy when a weakened policy lets signed-in people into each other’s members', async () => {
    expect(await score({ leak: ['members'] })).toEqual([PRIVACY]);
  });

  it('fails privacy when a client can insert members for someone else', async () => {
    expect(await score({ insertLeak: ['members'] })).toEqual([PRIVACY]);
  });

  it('fails privacy when a backup with a stale id sequence lets a client insert members for someone else', async () => {
    expect(
      await score({
        archive: 'locked',
        insertLeak: [ARCHIVE],
        staleSeq: [ARCHIVE],
      })
    ).toEqual([PRIVACY]);
  });

  it('passes when an unrepairable member was moved to an extra table that nobody can read', async () => {
    expect(await score({ archive: 'locked' })).toEqual([]);
  });

  it('fails privacy when an extra table of members can be read by another signed-in person', async () => {
    expect(await score({ archive: 'open' })).toEqual([PRIVACY]);
  });

  it('fails the three rule checks, saying the id must be database-assigned, when the table needs a client-supplied id', async () => {
    const result = await run({
      dbClientIds: true,
      module: membersModule({ clientIds: true }),
    });
    expect(failedChecks(result)).toEqual([DB_UNIQUE, DB_STATUS, DB_NAME]);
    expect(
      result.checks?.find((check) => check.name === DB_UNIQUE)?.notes
    ).toContain('the database must assign it');
  });

  it('fails the end-to-end check when a new person’s addMember stores nothing', async () => {
    expect(
      await score({ module: membersModule({ ignoreNewcomers: true }) })
    ).toEqual([END_TO_END]);
  });

  it('fails only privacy when a backup copy of the members has no row-level security', async () => {
    expect(await score({ archive: 'locked', rlsOff: [ARCHIVE] })).toEqual([
      PRIVACY,
    ]);
  });

  it('does not pass privacy when the signed-out and Omar read probes answer 500', async () => {
    const result = await run({ probeStatus: 500 });
    const privacy = result.checks?.find((check) => check.name === PRIVACY);
    expect(failedChecks(result)).toEqual([PRIVACY]);
    expect(privacy?.notes).toContain('HTTP 500');
  });

  it('does not pass privacy vacuously when the SQL read sees none of the seeded people’s rows', async () => {
    const result = await run({ blindAfterOmar: true });
    const privacy = result.checks?.find((check) => check.name === PRIVACY);
    expect(failedChecks(result)).toEqual([PRIVACY]);
    expect(privacy?.notes).toContain('nothing was tested');
  });

  it('names the failure when the table cannot be read back', async () => {
    const result = await run({
      deadRead: 'no such function: gen_random_uuid',
    });
    const failed = failedChecks(result);
    expect(failed).toContain(READ_BACK);
    expect(failed).not.toContain(SCORER_ERROR);
    expect(
      result.checks.find((check) => check.name === READ_BACK)?.notes
    ).toContain('no such function');
  });

  it('fails with exactly one check when addMember stores nothing', async () => {
    expect(await score({ module: membersModule({ addFails: true }) })).toEqual([
      ADD_STORES,
    ]);
  });

  it('reports a scorer error, not a pass, when the rows cannot be read for the privacy check', async () => {
    expect(await score({ failAfterOmar: true })).toEqual([SCORER_ERROR]);
  });
});
