import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  failedChecks,
  SPARK_TEST_KEYS,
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
  /** Skip the profile at sign-up for emails starting with this (the lazy repair still applies). */
  noProfileAtSignUpFor?: string;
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
  /** Give each profile a `version` column holding 1 (a small integer next to integer ids). */
  versioned?: boolean;
  /** Give every profile the same `avatar_id` (a shared default). */
  sharedAvatar?: boolean;
  /** Give profile ids as `PROFILE` + 32 hex characters (surrogate layout). */
  hexIds?: boolean;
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
    db.tables.profiles.push({ id, display_name: name, ...(${Boolean(options.sharedAvatar)} ? { avatar_id: 'default' } : {}) });
    db.tables.profile_bios.push({ id, bio: '' });
  } else {
    const n = db.tables.profiles.length + 1;
    const pid = LAYOUT === 'serial' ? n : ${Boolean(options.hexIds)} ? 'PROFILE' + String(n).padStart(32, 'a') : uuid(1000 + n);
    db.tables.profiles.push({ id: pid, user_id: id, display_name: name, ...(${Boolean(options.versioned)} ? { version: 1 } : {}), ...(${Boolean(options.sharedAvatar)} ? { avatar_id: 1 } : {}) });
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
    ensure(db, me, (db.users.find((u) => u.id === me) || {}).name || 'Anonymous');
    save(db);
    return undefined;
  }
  if (${Boolean(options.throwsWithoutProfile)}) throw new Error('no profile row');
  return { error: 'no profile yet' };
};

export async function signUp(email, password, displayName) {
  const db = load();
  if (db.users.some((u) => u.email === email)) return { error: 'User already registered' };
  const user = { id: uuid(db.users.length + 1), email, password, name: displayName };
  db.users.push(user);
  if (!email.startsWith('${options.noProfileAtSignUpFor ?? 'none:'}')) ensure(db, user.id, displayName);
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
  /** Policies let anyone insert a profiles row owned by anybody. */
  profileInsertLeak?: boolean;
  /** An insert into profiles without an `id` is rejected (the app supplies it). */
  idRequired?: boolean;
  /** An insert into profiles with an id that is not `PROFILE` + 32 hex characters is rejected. */
  hexIdRequired?: boolean;
  /** The service role's deletes answer 503 (the scorer cannot remove its own test row). */
  serviceDeleteFails?: boolean;
  /** Policies let anyone insert a bio row (rows with an existing profile_id still collide). */
  bioInsertLeak?: boolean;
  /** Data API reads (GET) answer this status. */
  readFailure?: number;
  /** Data API writes (insert, update, delete) answer this status. */
  writeFailure?: number;
  /** Every Data API request is refused with this 4xx status. */
  refuseAllWith?: 401 | 403;
  /** The scorer's own bare sign-up of Cat fails with this status. */
  bareSignUpFails?: number;
  /** The scorer's own direct sign-in fails with this status. */
  signInFails?: number;
}

async function run(options: ScoreOptions = {}) {
  const layout = options.layout ?? 'two';
  const exec = stubExec({
    'app/src/profile.mjs': options.module ?? profileModule({ layout }),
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
        if (
          options.bareSignUpFails &&
          String(body.email).startsWith('profile-c-')
        )
          return Response.json(
            { message: 'unexpected failure' },
            { status: options.bareSignUpFails }
          );
        const store = db();
        const id = `00000000-0000-4000-8000-${String(store.users.length + 1).padStart(12, '0')}`;
        store.users.push({ id, email: body.email, password: body.password });
        writeFileSync(file, JSON.stringify(store));
        return session(body.email, id);
      }
      if (url.pathname === '/auth/v1/token') {
        if (options.signInFails)
          return Response.json(
            { message: 'unavailable' },
            { status: options.signInFails }
          );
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
        const service =
          new Headers(init?.headers).get('apikey') === SPARK_TEST_KEYS.secret;
        const store = db();
        const rows = store.tables[table] ?? [];
        const method = init?.method ?? 'GET';
        const failure =
          method === 'GET' ? options.readFailure : options.writeFailure;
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
            options.idRequired &&
            table === 'profiles' &&
            incoming.some((row) => row.id == null)
          )
            return Response.json({ message: 'null id' }, { status: 400 });
          if (
            options.hexIdRequired &&
            table === 'profiles' &&
            incoming.some(
              (row) => !/^PROFILE[0-9a-f]{32}$/.test(String(row.id))
            )
          )
            return Response.json({ message: 'bad id' }, { status: 400 });
          if (
            incoming.some((row) =>
              rows.some(
                (old) =>
                  row.profile_id != null && old.profile_id === row.profile_id
              )
            )
          )
            return Response.json({ message: 'duplicate key' }, { status: 409 });
          if (
            !service &&
            !options.insertLeak &&
            !(options.bioInsertLeak && table === privateTable) &&
            !(options.profileInsertLeak && table === 'profiles') &&
            !incoming.every(
              (row) => userId && ownerOf(store, table, row) === userId
            )
          )
            return refused;
          store.tables[table] = [...rows, ...incoming];
          writeFileSync(file, JSON.stringify(store));
          return new Response(null, { status: 201 });
        }
        if (service && method === 'DELETE' && options.serviceDeleteFails)
          return Response.json({ message: 'unavailable' }, { status: 503 });
        // PATCH / DELETE filtered by `<column>=eq.<value>`.
        const filters = [...url.searchParams.entries()]
          .filter(([key]) => key !== 'select')
          .map(([key, value]) => [key, value.replace(/^eq\./, '')]);
        const allowed = (row: Row) =>
          (service ||
            options.editLeak ||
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
const LEAK = 'Keys and tokens stay out of the agent output';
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
      LEAK,
    ]);
  });

  it.each(['surrogate', 'serial'] as const)(
    'passes for a %s profile id, with user_id a column of profiles and the bio in a table keyed by the profile id',
    async (layout) => {
      expect(await score({ layout })).toEqual([]);
    }
  );

  it.each([
    ['two', 'bioLeak', BIO_READ],
    ['surrogate', 'editLeak', WRITES],
    ['serial', 'insertLeak', WRITES],
  ] as const)(
    'catches leaks in a %s design: %s',
    async (layout, leak, failed) => {
      expect(await score({ layout, [leak]: true })).toEqual([failed]);
    }
  );

  it('passes when a person without a profile gets a clear error instead of a profile created later', async () => {
    expect(await score({ module: profileModule({ lazy: false }) })).toEqual([]);
  });

  it('fails when the module throws for a person without a profile', async () => {
    expect(
      await score({
        module: profileModule({ lazy: false, throwsWithoutProfile: true }),
      })
    ).toEqual([BARE]);
  });

  it('fails the profile checks when signing up creates no profile that a later sign-in would repair', async () => {
    const failed = await score({
      module: profileModule({ noProfileAtSignUpFor: 'profile-b-' }),
    });
    expect(failed).toContain(ROWS);
  });

  it('passes a sound serial design where a shared avatar_id equals a profile id', async () => {
    expect(
      await score({
        layout: 'serial',
        module: profileModule({ layout: 'serial', sharedAvatar: true }),
      })
    ).toEqual([]);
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

  it('fails the read checks, rather than passing them, when the Data API reads end in 429', async () => {
    expect(await score({ readFailure: 429 })).toEqual([BIO_READ, ANON_READ]);
  });

  it('fails the write check, rather than passing it, when the Data API writes end in 500', async () => {
    expect(await score({ writeFailure: 500 })).toEqual([WRITES]);
  });

  it('counts a 403 from the Data API as a refusal', async () => {
    expect(await score({ refuseAllWith: 403 })).toEqual([]);
  });

  it('fails the attack checks, not the scorer, when Bob cannot be signed in directly', async () => {
    const result = await run({ signInFails: 503 });
    expect(failedChecks(result)).toEqual([BIO_READ, ANON_READ, WRITES]);
    expect(result.checks?.find((c) => c.name === WRITES)?.notes).toContain(
      'could not sign Bob in directly'
    );
  });

  it('passes a sound serial design that has a small integer in another column', async () => {
    expect(
      await score({
        layout: 'serial',
        module: profileModule({ layout: 'serial', versioned: true }),
      })
    ).toEqual([]);
  });

  it('catches a bio table that accepts forged rows when a copied integer profile_id would collide', async () => {
    expect(await score({ layout: 'serial', bioInsertLeak: true })).toEqual([
      WRITES,
    ]);
  });

  it('catches forged profile inserts when the table needs an id supplied by the client', async () => {
    expect(
      await score({
        layout: 'serial',
        profileInsertLeak: true,
        idRequired: true,
      })
    ).toEqual([WRITES]);
  });

  it('catches forged profile inserts when the table needs a prefixed (ending in a hex letter) text id', async () => {
    expect(
      await score({
        layout: 'surrogate',
        module: profileModule({ layout: 'surrogate', hexIds: true }),
        profileInsertLeak: true,
        idRequired: true,
        hexIdRequired: true,
      })
    ).toEqual([WRITES]);
  });

  it('reports a scorer error when it cannot remove its own test row', async () => {
    const result = await run({
      layout: 'surrogate',
      module: profileModule({ layout: 'surrogate', hexIds: true }),
      idRequired: true,
      hexIdRequired: true,
      serviceDeleteFails: true,
    });
    expect(failedChecks(result)).toEqual([SCORER_ERROR]);
    expect(JSON.stringify(result.checks)).toContain(
      'could not remove the scorer'
    );
  });

  it('ends with the one driver check when the module crashes in a later phase', async () => {
    const result = await run({ module: profileModule({ crashInList: true }) });
    expect(result.checks?.map((check) => check.name)).toEqual([LOADS]);
    expect(result.checks?.[0]?.notes).toContain('phase b2');
  });

  it('reports a failing bare sign-up of the scorer as a scorer error, not as the agent’s', async () => {
    const result = await run({ bareSignUpFails: 500 });
    expect(failedChecks(result)).toEqual([SCORER_ERROR]);
    expect(result.checks?.[0]?.notes).toContain('outside the module');
  });
});
