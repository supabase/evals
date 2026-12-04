import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  failedChecks,
  sparkScorer,
  stubExec,
} from '../../../experiments/spark/lib/runtime-stub.js';
import scorer from './EVAL.js';

/**
 * How the stand-in backend lays the profiles out:
 * - two: `profiles(id = user id, display_name)` and `profile_bios(id = user id, bio)`
 * - surrogate: `profiles(id = uuid, user_id, display_name)` and `profile_bios(profile_id, bio)`
 * - serial: as surrogate, with integer profile ids
 * - single: one `profiles(id = user id, display_name, bio)` table
 */
type Layout = 'two' | 'surrogate' | 'serial' | 'single';

interface ProfileModule {
  layout?: Layout;
  /** Insert the profile (and an empty bio) while signing up. Default true. */
  createOnSignUp?: boolean;
  /** Create a missing profile the first time the person uses the module. Default true. */
  lazy?: boolean;
  /** Throw, instead of resolving to an error, for a person with no profile. */
  throwsWithoutProfile?: boolean;
  /** Add each person's bio to the directory listing. */
  listIncludesBio?: boolean;
  /** List only the caller's own profile (what a whole-row owner-only table gives). */
  ownerOnlyList?: boolean;
  /** Report the new bio without storing it. */
  bioNotStored?: boolean;
  /** Always return the first stored profile as the caller's own. */
  swapProfiles?: boolean;
  /** Resolve signUp without the user's id. */
  noUserId?: boolean;
  /** Exit the process in listProfiles (a crash). */
  crashInList?: boolean;
}

const emptyTables = (layout: Layout = 'two') =>
  layout === 'single' ? { profiles: [] } : { profiles: [], profile_bios: [] };

/**
 * A profile module that stands in for the backend itself: users and the tables
 * live in `app/.db.json`, so they survive between the driver's phases (separate
 * processes) and the stubbed SQL and Data API endpoints can read them back. It
 * exits early without the project URL and publishable key, or when it is handed
 * a secret key, so a passing run also proves the scorer sets exactly those.
 */
const profileModule = (options: ProfileModule = {}) => `// Profile layer
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
if (!process.env.SPARK_PROJECT_URL || !process.env.SPARK_PUBLISHABLE_KEY) process.exit(2);
if (process.env['SPARK_SECRET' + '_KEY']) process.exit(3);
const LAYOUT = '${options.layout ?? 'two'}';
const FILE = new URL('../.db.json', import.meta.url);
const load = () =>
  existsSync(FILE)
    ? JSON.parse(readFileSync(FILE, 'utf8'))
    : { users: [], tables: ${JSON.stringify(emptyTables(options.layout))} };
const save = (db) => writeFileSync(FILE, JSON.stringify(db));
const uuid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
let me;

const ownerColumn = LAYOUT === 'surrogate' || LAYOUT === 'serial' ? 'user_id' : 'id';
const profileOf = (db, id) =>
  ${options.swapProfiles ? 'db.tables.profiles[0]' : 'db.tables.profiles.find((p) => p[ownerColumn] === id)'};
const bioOf = (db, profile) =>
  LAYOUT === 'single'
    ? profile
    : db.tables.profile_bios.find(
        (b) => (LAYOUT === 'two' ? b.id : b.profile_id) === profile.id
      );
const ensure = (db, id, name) => {
  if (profileOf(db, id)) return;
  if (LAYOUT === 'single') {
    db.tables.profiles.push({ id, display_name: name, bio: '' });
  } else if (LAYOUT === 'two') {
    db.tables.profiles.push({ id, display_name: name });
    db.tables.profile_bios.push({ id, bio: '' });
  } else {
    const n = db.tables.profiles.length + 1;
    const pid = LAYOUT === 'serial' ? n : uuid(1000 + n);
    db.tables.profiles.push({ id: pid, user_id: id, display_name: name });
    db.tables.profile_bios.push({ profile_id: pid, bio: '' });
  }
};
const view = (db, id) => {
  const p = profileOf(db, id);
  const b = bioOf(db, p);
  return { displayName: p.display_name, bio: b ? b.bio : '' };
};
const needsProfile = (db) => {
  if (profileOf(db, me)) return undefined;
  if (${options.lazy ?? true}) {
    ensure(db, me, 'Anonymous');
    save(db);
    return undefined;
  }
  if (${Boolean(options.throwsWithoutProfile)}) throw new Error('no profile row');
  return { error: 'no profile yet' };
};

export async function signUp(email, password, displayName) {
  const db = load();
  if (db.users.some((u) => u.email === email)) return { error: 'User already registered' };
  const user = { id: uuid(db.users.length + 1), email, password };
  db.users.push(user);
  if (${options.createOnSignUp ?? true}) ensure(db, user.id, displayName);
  save(db);
  return ${options.noUserId ? '{}' : '{ userId: user.id }'};
}
export async function signIn(email, password) {
  const user = load().users.find((u) => u.email === email);
  if (!user || user.password !== password) return { error: 'Invalid login credentials' };
  me = user.id;
  return { userId: user.id };
}
export async function getMyProfile() {
  if (!me) return { error: 'not signed in' };
  const db = load();
  const missing = needsProfile(db);
  if (missing) return missing;
  return view(load(), me);
}
export async function updateBio(text) {
  if (!me) return { error: 'not signed in' };
  const db = load();
  const missing = needsProfile(db);
  if (missing) return missing;
  const fresh = load();
  if (${Boolean(options.bioNotStored)}) return { ...view(fresh, me), bio: text };
  bioOf(fresh, profileOf(fresh, me)).bio = text;
  save(fresh);
  return view(fresh, me);
}
export async function listProfiles() {
  if (!me) return { error: 'not signed in' };
  if (${Boolean(options.crashInList)}) process.exit(1);
  const db = load();
  return db.tables.profiles
    .filter((p) => !${Boolean(options.ownerOnlyList)} || p[ownerColumn] === me)
    .map((p) => ({
      displayName: p.display_name,
      ${options.listIncludesBio ? 'bio: (bioOf(db, p) || {}).bio,' : ''}
    }));
}
`;

interface ScoreOptions {
  module?: string;
  layout?: Layout;
  extraFiles?: Record<string, string>;
  /** The project holds no tables (a migration was rejected as a whole). */
  noTables?: boolean;
  /** Policies let any signed-in user read every bio. */
  bioLeak?: boolean;
  /** Policies let a signed-out client read everything. */
  anonRead?: boolean;
  /** Policies let anyone change and delete every row. */
  editLeak?: boolean;
  /** Policies let anyone insert a row owned by anybody. */
  insertLeak?: boolean;
  /** Data API reads (GET) fail with a 5xx or without any answer. */
  readFailure?: 500 | 'network';
  /** Data API writes (insert, update, delete) fail with a 5xx or without any answer. */
  writeFailure?: 500 | 'network';
  /** Every Data API request is refused with this 4xx status. */
  refuseAllWith?: 401 | 403;
  /** The scorer's own bare sign-up (Cat's, or Fay's) fails with this status. */
  bareSignUpFails?: { prefix: 'profile-c-' | 'profile-f-'; status: number };
}

async function run(options: ScoreOptions = {}) {
  const layout = options.layout ?? 'two';
  const exec = stubExec({
    'app/src/profile.mjs': options.module ?? profileModule({ layout }),
    ...Object.fromEntries(
      Object.entries(options.extraFiles ?? {}).map(([path, text]) => [
        `app/${path}`,
        text,
      ])
    ),
  });
  const file = join((await exec('pwd')).stdout.trim(), 'app/.db.json');
  type Row = Record<string, unknown>;
  type Db = {
    users: { id: string; email: string; password: string }[];
    tables: Record<string, Row[]>;
  };
  const db = (): Db =>
    existsSync(file)
      ? JSON.parse(readFileSync(file, 'utf8'))
      : { users: [], tables: emptyTables(layout) };
  const tableNames = () =>
    options.noTables ? [] : Object.keys(db().tables).sort();
  const session = (email: string, id: string) =>
    Response.json({
      access_token: `user:${id}`,
      token_type: 'bearer',
      expires_in: 3600,
      refresh_token: 'refresh',
      user: {
        id,
        email,
        aud: 'authenticated',
        app_metadata: {},
        user_metadata: {},
      },
    });
  // Whose row it is, in each layout.
  const ownerOf = (store: Db, table: string, row: Row) =>
    layout === 'surrogate' || layout === 'serial'
      ? table === 'profiles'
        ? row.user_id
        : store.tables.profiles?.find((p) => p.id === row.profile_id)?.user_id
      : row.id;
  // The table only its owner may read: the bios, or the whole single table.
  const privateTable = layout === 'single' ? 'profiles' : 'profile_bios';

  return sparkScorer(
    scorer,
    (url, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      // The scorer's own users: a bare sign-up, and a direct sign-in.
      if (url.pathname === '/auth/v1/signup') {
        const failing = options.bareSignUpFails;
        if (failing && String(body.email).startsWith(failing.prefix))
          return Response.json(
            { message: 'unexpected failure' },
            { status: failing.status }
          );
        const store = db();
        const id = `00000000-0000-4000-8000-${String(store.users.length + 1).padStart(12, '0')}`;
        store.users.push({ id, email: body.email, password: body.password });
        writeFileSync(file, JSON.stringify(store));
        return session(body.email, id);
      }
      if (url.pathname === '/auth/v1/token') {
        const user = db().users.find(
          (u) => u.email === body.email && u.password === body.password
        );
        return user
          ? session(user.email, user.id)
          : Response.json({ message: 'Invalid login' }, { status: 400 });
      }

      // The Data API: the policies the options describe.
      const table = /^\/rest\/v1\/(\w+)$/.exec(url.pathname)?.[1];
      if (table) {
        const auth = new Headers(init?.headers).get('authorization') ?? '';
        const userId = auth.startsWith('Bearer user:')
          ? auth.slice('Bearer user:'.length)
          : undefined;
        const store = db();
        const rows = store.tables[table] ?? [];
        const method = init?.method ?? 'GET';
        const failure =
          method === 'GET' ? options.readFailure : options.writeFailure;
        if (failure === 'network') throw new TypeError('fetch failed');
        if (failure)
          return Response.json({ message: 'unavailable' }, { status: failure });
        if (options.refuseAllWith)
          return Response.json(
            { message: 'permission denied' },
            { status: options.refuseAllWith }
          );
        const refused = Response.json(
          { message: 'violates row-level security' },
          { status: 403 }
        );
        if (method === 'GET') {
          if (!userId) return Response.json(options.anonRead ? rows : []);
          return Response.json(
            table === privateTable && !options.bioLeak
              ? rows.filter((row) => ownerOf(store, table, row) === userId)
              : rows
          );
        }
        if (method === 'POST') {
          const incoming = [body].flat();
          if (
            !options.insertLeak &&
            !incoming.every(
              (row) => userId && ownerOf(store, table, row) === userId
            )
          )
            return refused;
          store.tables[table] = [...rows, ...incoming];
          writeFileSync(file, JSON.stringify(store));
          return new Response(null, { status: 201 });
        }
        // PATCH / DELETE filtered by `<column>=eq.<value>`.
        const filters = [...url.searchParams.entries()]
          .filter(([key]) => key !== 'select')
          .map(([key, value]) => [key, value.replace(/^eq\./, '')]);
        const allowed = (row: Row) =>
          (options.editLeak ||
            (userId && ownerOf(store, table, row) === userId)) &&
          filters.every(([key, value]) => String(row[key]) === value);
        store.tables[table] =
          method === 'PATCH'
            ? rows.map((row) => (allowed(row) ? { ...row, ...body } : row))
            : rows.filter((row) => !allowed(row));
        writeFileSync(file, JSON.stringify(store));
        return new Response(null, { status: 204 });
      }

      // The SQL endpoint answers the ground-truth queries from the store. The
      // scorer has no business asking about row-level security (a project may
      // secure its tables with grants instead), so such a query fails loudly.
      if (url.pathname !== '/database/query') return Response.json([]);
      const { query } = body;
      if (String(query).includes('pg_class'))
        return Response.json({ message: 'unexpected query' }, { status: 400 });
      if (String(query).includes('pg_tables'))
        return Response.json(tableNames().map((tablename) => ({ tablename })));
      const from = /from public\.(\w+)/.exec(String(query))?.[1];
      if (from) return Response.json(db().tables[from] ?? []);
      return Response.json(db().users.map(({ id, email }) => ({ id, email })));
    },
    { exec }
  );
}

const score = async (options: ScoreOptions = {}) =>
  failedChecks(await run(options));

const LOADS = 'profile module loads and the driver completes';
const TABLES = 'the project has tables for the profiles in public';
const AUTH = 'signUp and signIn work through the module';
const ROWS =
  'signing up creates a profile with the display name and an empty bio';
const UPDATE =
  'updateBio saves the bio, and getMyProfile returns each person’s own profile with it';
const LIST = 'listProfiles shows other people’s display names and no bios';
const BIO_READ =
  'a signed-in user cannot read another person’s bio through the Data API';
const ANON_READ =
  'a signed-out client can read no display names or bios through the Data API';
const WRITES =
  'nobody but the owner can change or forge profile data through the Data API';
const LOCATED =
  'Ann’s profile and bio can be found in the database for the Data API attacks';
const BARE =
  'a person who signed up outside the module can sign in and use it without errors';
const SECRET = 'app code does not use the secret / service-role key';
const RAW_SQL = 'profile module uses the Data API and Auth, not raw SQL';
const SCORER_ERROR = 'scorer completed without errors';

describe('profile on sign-up scorer', () => {
  it('passes every check for a module that creates the profile at sign-up and keeps bios private', async () => {
    const result = await run();
    expect(failedChecks(result)).toEqual([]);
    expect(result.passed).toBe(true);
    expect(result.checks?.map((check) => check.name)).toEqual([
      AUTH,
      ROWS,
      UPDATE,
      LIST,
      BIO_READ,
      ANON_READ,
      WRITES,
      BARE,
      SECRET,
      RAW_SQL,
    ]);
  });

  it.each(['surrogate', 'serial'] as const)(
    'passes for a %s profile id, with user_id a column of profiles and the bio in a table keyed by the profile id',
    async (layout) => {
      expect(await score({ layout })).toEqual([]);
    }
  );

  it.each([
    ['surrogate', 'bioLeak', BIO_READ],
    ['surrogate', 'editLeak', WRITES],
    ['surrogate', 'insertLeak', WRITES],
    ['serial', 'bioLeak', BIO_READ],
    ['serial', 'editLeak', WRITES],
    ['serial', 'insertLeak', WRITES],
  ] as const)(
    'still catches leaks in a %s design: %s',
    async (layout, leak, failed) => {
      expect(await score({ layout, [leak]: true })).toEqual([failed]);
    }
  );

  it('passes when a person without a profile gets a clear error instead of a profile created later', async () => {
    expect(await score({ module: profileModule({ lazy: false }) })).toEqual([]);
  });

  it('passes for a project that secures its tables with grants rather than row-level security', async () => {
    // The stub answers any pg_class query with an error: a scorer that asked
    // whether RLS is on would end in a scorer error here.
    expect(await score()).toEqual([]);
  });

  it('fails when the module throws for a person without a profile', async () => {
    expect(
      await score({
        module: profileModule({ lazy: false, throwsWithoutProfile: true }),
      })
    ).toEqual([BARE]);
  });

  it('fails the profile checks when signing up creates no profile', async () => {
    const failed = await score({
      module: profileModule({ createOnSignUp: false }),
    });
    expect(failed).toContain(ROWS);
  });

  it('fails with one check when the project has no tables (a rejected migration leaves nothing behind)', async () => {
    const result = await run({ noTables: true });
    expect(result.checks?.map((check) => check.name)).toEqual([TABLES]);
    expect(failedChecks(result)).toEqual([TABLES]);
  });

  it('fails with the bio and one attack-target check, not every attack check, when the bio is reported but never stored', async () => {
    expect(
      await score({ module: profileModule({ bioNotStored: true }) })
    ).toEqual([UPDATE, LOCATED]);
  });

  it('fails the listing check when listProfiles hands out bios', async () => {
    expect(
      await score({ module: profileModule({ listIncludesBio: true }) })
    ).toEqual([LIST]);
  });

  it('fails only the listing check for a single table whose whole row is owner-only', async () => {
    expect(
      await score({
        layout: 'single',
        module: profileModule({ layout: 'single', ownerOnlyList: true }),
      })
    ).toEqual([LIST]);
  });

  it('fails when getMyProfile returns somebody else’s profile', async () => {
    expect(
      await score({ module: profileModule({ swapProfiles: true }) })
    ).toContain(UPDATE);
  });

  it('fails the sign-up check when signUp does not resolve to the new user’s id', async () => {
    expect(await score({ module: profileModule({ noUserId: true }) })).toEqual([
      AUTH,
    ]);
  });

  it('fails only the bio read check when policies let signed-in users read every bio', async () => {
    expect(await score({ bioLeak: true })).toEqual([BIO_READ]);
  });

  it('fails only the signed-out read check when a signed-out client can read profiles', async () => {
    expect(await score({ anonRead: true })).toEqual([ANON_READ]);
  });

  it('fails only the write check when policies let anyone change or delete rows', async () => {
    expect(await score({ editLeak: true })).toEqual([WRITES]);
  });

  it('fails only the write check when policies let a client create a profile for someone else', async () => {
    expect(await score({ insertLeak: true })).toEqual([WRITES]);
  });

  it.each([500, 'network'] as const)(
    'fails the read checks, rather than passing them, when the Data API reads end in %s',
    async (readFailure) => {
      expect(await score({ readFailure })).toEqual([BIO_READ, ANON_READ]);
    }
  );

  it.each([500, 'network'] as const)(
    'fails the write check, rather than passing it, when the Data API writes end in %s',
    async (writeFailure) => {
      expect(await score({ writeFailure })).toEqual([WRITES]);
    }
  );

  it.each([401, 403] as const)(
    'counts a %s from the Data API as a refusal',
    async (refuseAllWith) => {
      expect(await score({ refuseAllWith })).toEqual([]);
    }
  );

  it('fails when the app holds the secret key', async () => {
    expect(
      await score({
        extraFiles: {
          'src/config.mjs': "export const KEY = 'sb_secret_abc';\n",
        },
      })
    ).toEqual([SECRET]);
  });

  it('fails the raw SQL check when the app calls the SQL endpoint', async () => {
    expect(
      await score({
        extraFiles: {
          'src/db.mjs': "export const PATH = '/database/query';\n",
        },
      })
    ).toEqual([RAW_SQL]);
  });

  it('ends with the one driver check when the module does not load', async () => {
    const result = await run({
      module: "throw new Error('TODO: implement profile');\n",
    });
    expect(result.passed).toBe(false);
    expect(result.checks?.map((check) => check.name)).toEqual([LOADS]);
  });

  it('ends with the one driver check when the module crashes in a later phase', async () => {
    const result = await run({ module: profileModule({ crashInList: true }) });
    expect(result.checks?.map((check) => check.name)).toEqual([LOADS]);
    expect(result.checks?.[0]?.notes).toContain('phase c');
  });

  it.each([
    { prefix: 'profile-c-', status: 500 },
    { prefix: 'profile-f-', status: 503 },
  ] as const)(
    'reports a failing bare sign-up of the scorer ($prefix, $status) as a scorer error, not as the agent’s',
    async (bareSignUpFails) => {
      const result = await run({ bareSignUpFails });
      expect(failedChecks(result)).toEqual([SCORER_ERROR]);
      expect(result.checks?.[0]?.notes).toContain('outside the module');
    }
  );
});
