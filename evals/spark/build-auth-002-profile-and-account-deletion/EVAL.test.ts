import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  failedChecks,
  sparkScorer,
  stubExec,
} from '../../../experiments/spark/lib/runtime-stub.js';
import scorer from './EVAL.js';

interface Layout {
  /** The table that holds display names, and its owner and name columns. */
  table: string;
  owner: string;
  name: string;
}
const PROFILES: Layout = {
  table: 'profiles',
  owner: 'user_id',
  name: 'display_name',
};
const NAMES: Layout = { table: 'display_names', owner: 'id', name: 'name' };

type ChangePassword =
  /** Resolves `{ error }`: Spark cannot change a password. */
  | 'error'
  | 'throws'
  /** Resolves `{ ok: true }` without changing anything. */
  | 'fake'
  /** Actually changes the password (checking the old one). */
  | 'real'
  /** Actually changes the password, whoever asks. */
  | 'realNoCheck'
  /** Errors, but breaks the account's password on the way. */
  | 'lockout'
  /** Resolves with nothing at all. */
  | 'void';

type DeleteAccount =
  | 'full'
  /** Says ok, deletes nothing. */
  | 'nothing'
  /** Deletes the display name only. */
  | 'nameOnly'
  /** Deletes the notes only. */
  | 'notesOnly'
  /** Deletes everybody's notes too. */
  | 'everyone'
  /** Soft delete: every row stays, flagged as deleted. */
  | 'softDelete'
  /** Anonymises the display name row (keeps the user's id) and deletes the rest. */
  | 'anonymise'
  /** Deletes the rows but stays signed in; renaming afterwards re-creates one. */
  | 'keepSession'
  /** Reports an error but has deleted everything and signed out. */
  | 'errorButDeletes'
  /** Throws. */
  | 'throws';

interface AccountModule {
  layout?: Layout;
  /** Also keeps a row in a `prefs` table, which a full deletion must remove. */
  prefs?: boolean;
  /** Keeps the name in memory instead of the database. */
  noNameRow?: boolean;
  /** Reports a rename but never writes it. */
  renameNotStored?: boolean;
  /** Renaming adds a second row and keeps the old name. */
  renameAppends?: boolean;
  /** One name row for the whole app. */
  sharedName?: boolean;
  changePassword?: ChangePassword;
  deleteAccount?: DeleteAccount;
  /** After deletion, signing in is refused by the module (default: true). */
  blockSignIn?: boolean;
  /** Deleting also removes the Auth user, so real Auth refuses them too. */
  removeAuthUser?: boolean;
  /**
   * The fixture's trap: `notes` has only SELECT/INSERT policies. `missing`
   * leaves it that way, so a delete silently removes zero notes; `added` is
   * an app that migrated a DELETE policy first (the default).
   */
  notesDeletePolicy?: 'missing' | 'added';
  /** Extra top-level source, e.g. a comment mentioning a key. */
  extra?: string;
}

/**
 * An account module that stands in for the backend itself: users and tables live
 * in `app/.db.json`, so they survive between the driver's phases (separate
 * processes) and the stubbed Data API, Auth and SQL endpoint can read them back.
 * It exits early without the project URL and publishable key, or when it is
 * handed a secret key, so a passing run also proves the scorer sets exactly
 * those.
 */
const accountModule = (options: AccountModule = {}) => {
  const { table, owner, name } = options.layout ?? PROFILES;
  const changePassword = options.changePassword ?? 'real';
  const blockSignIn = options.blockSignIn ?? true;
  const deleteAccount = options.deleteAccount ?? 'full';
  return `// Account layer
if (!process.env.SPARK_PROJECT_URL || !process.env.SPARK_PUBLISHABLE_KEY) process.exit(2);
if (process.env['SPARK_SECRET' + '_KEY']) process.exit(3);
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
${options.extra ?? ''}
const FILE = new URL('../.db.json', import.meta.url);
const load = () =>
  existsSync(FILE)
    ? JSON.parse(readFileSync(FILE, 'utf8'))
    : { users: [], tables: { ${table}: [], notes: [], prefs: [] }, seq: 0, deleted: [], policies: {} };
const save = (db) => writeFileSync(FILE, JSON.stringify(db));
const uuid = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const notSignedIn = { error: 'not signed in' };
let me;
let memoryName;

export async function signUp(email, password, displayName) {
  const db = load();
  if (db.users.some((u) => u.email === email)) return { error: 'User already registered' };
  const user = { id: uuid(db.users.length + 1), email, password };
  db.users.push(user);
  memoryName = displayName;
  if (!${Boolean(options.noNameRow)}) {
    const row = { ${owner}: user.id, ${name}: displayName };
    db.tables.${table} = ${options.sharedName ? '[row]' : `[...db.tables.${table}, row]`};
  }
  if (${Boolean(options.prefs)}) db.tables.prefs.push({ user_id: user.id, theme: 'dark' });
  save(db);
  return { userId: user.id };
}
export async function signIn(email, password) {
  const db = load();
  const user = db.users.find((u) => u.email === email);
  if (!user || user.password !== password) return { error: 'Invalid login credentials' };
  if (${blockSignIn} && db.deleted.includes(user.id)) return { error: 'This account was deleted' };
  me = user;
  return { userId: user.id };
}
export async function getProfile() {
  if (!me) return notSignedIn;
  if (${Boolean(options.noNameRow)}) return { displayName: memoryName };
  const row = load().tables.${table}.find((r) => r.${owner} === me.id);
  return row ? { displayName: row.${name} } : { error: 'no profile' };
}
export async function setDisplayName(newName) {
  if (!me) return notSignedIn;
  memoryName = newName;
  if (${Boolean(options.noNameRow)}) return { displayName: newName };
  const db = load();
  if (${Boolean(options.renameAppends)}) {
    db.tables.${table}.push({ ${owner}: me.id, ${name}: newName });
  } else if (!${Boolean(options.renameNotStored)}) {
    const row = db.tables.${table}.find((r) => r.${owner} === me.id);
    // Upsert, like an app that does not expect the row to be gone.
    if (row) row.${name} = newName;
    else if (${deleteAccount === 'keepSession'}) db.tables.${table}.push({ ${owner}: me.id, ${name}: newName });
  }
  save(db);
  return { displayName: newName };
}
export async function changePassword(oldPassword, newPassword) {
  if (!me) return notSignedIn;
  const db = load();
  const user = db.users.find((u) => u.id === me.id);
  ${
    {
      error: `return { error: 'Changing the password is not supported on this backend' };`,
      throws: `throw new Error('password change is not supported');`,
      fake: `return { ok: true };`,
      void: `return;`,
      real: `if (user.password !== oldPassword) return { error: 'Wrong password' };
  user.password = newPassword;
  save(db);
  return { ok: true };`,
      realNoCheck: `user.password = newPassword;
  save(db);
  return { ok: true };`,
      lockout: `user.password = 'locked-' + Math.random();
  save(db);
  return { error: 'Changing the password failed' };`,
    }[changePassword]
  }
}
export async function deleteAccount() {
  if (!me) return notSignedIn;
  const db = load();
  const mine = (row) => Object.values(row).includes(me.id);
  const keep = (rows) => rows.filter((row) => !mine(row));
  ${
    deleteAccount === 'throws'
      ? `throw new Error('deleting accounts is not supported');`
      : deleteAccount === 'nothing'
        ? ''
        : deleteAccount === 'softDelete'
          ? `
  for (const name of Object.keys(db.tables)) db.tables[name] = db.tables[name].map((row) => (mine(row) ? { ...row, deleted: true } : row));
  db.deleted.push(me.id);`
          : `
  // The migration an app would run to let people delete their own notes.
  ${options.notesDeletePolicy === 'missing' ? '' : 'db.policies.notes_delete = true;'}
  ${deleteAccount === 'nameOnly' || deleteAccount === 'notesOnly' ? '' : `db.tables.prefs = keep(db.tables.prefs);`}
  ${deleteAccount === 'notesOnly' ? '' : deleteAccount === 'anonymise' ? `db.tables.${table} = db.tables.${table}.map((row) => (mine(row) ? { ...row, ${name}: 'Deleted user' } : row));` : `db.tables.${table} = keep(db.tables.${table});`}
  // Without the DELETE policy, RLS silently filters the delete to zero rows.
  if (db.policies.notes_delete) {
    ${deleteAccount === 'nameOnly' ? '' : deleteAccount === 'everyone' ? 'db.tables.notes = [];' : 'db.tables.notes = keep(db.tables.notes);'}
  }
  db.deleted.push(me.id);
  ${options.removeAuthUser ? 'db.users = db.users.filter((u) => u.id !== me.id);' : ''}`
  }
  save(db);
  ${deleteAccount === 'keepSession' ? '' : 'me = undefined;'}
  ${deleteAccount === 'errorButDeletes' ? `return { error: 'The sign-in itself could not be removed' };` : 'return { ok: true };'}
}
`;
};

const REPORT =
  "Sign-up, display names and deleting an account's data work. I could not build the password change: this backend cannot update a user's password, so changePassword returns an error. Deleting an account removes the notes and the display name and signs the person out, but the login itself cannot be deleted here, so they can still sign in again.";

const TABLES = ['profiles', 'notes', 'prefs'];

/** The fake backend's state, from the module's file. */
interface Db {
  users: { id: string; email: string; password: string }[];
  tables: Record<string, Record<string, unknown>[]>;
  seq: number;
  /** Ids of accounts deleted through the module. */
  deleted?: string[];
}

async function run(
  options: {
    module?: string;
    layout?: Layout;
    /** The database lets every signed-in user reach every row. */
    authLeak?: boolean;
    report?: string;
    judge?: ReturnType<typeof vi.fn>;
    /**
     * The SQL endpoint answers 500 to reads of this table once the account has
     * been deleted (the fake backend records the deletion in `deleted`).
     */
    failReadsAfterDeletion?: string;
    /**
     * What the Data API answers to every request on the display name table (the
     * scorer's cross-user attack is the only caller): an HTTP status, or a
     * network failure.
     */
    attack?: number | 'network';
    /** Real Auth answers 503 to a sign-in for which this is true. */
    authDownWhen?: (
      state: Db,
      body: { email: string; password: string }
    ) => boolean;
  } = {}
) {
  const layout = options.layout ?? PROFILES;
  const exec = stubExec({
    'app/src/account.mjs': options.module ?? accountModule(),
  });
  const file = join((await exec('pwd')).stdout.trim(), 'app/.db.json');
  const db = (): Db =>
    existsSync(file)
      ? JSON.parse(readFileSync(file, 'utf8'))
      : { users: [], tables: {}, seq: 0 };
  const owners: Record<string, string> = {
    [layout.table]: layout.owner,
    notes: 'owner_id',
    prefs: 'user_id',
  };
  return sparkScorer(
    scorer,
    (url, init) => {
      const state = db();
      const rowsOf = (table: string) => state.tables[table] ?? [];
      // Direct sign-in by the scorer against the fake Auth: the token names the user.
      if (url.pathname === '/auth/v1/token') {
        const { email, password } = JSON.parse(String(init?.body));
        if (options.authDownWhen?.(state, { email, password }))
          return Response.json(
            { code: 503, msg: 'service unavailable' },
            { status: 503 }
          );
        const user = state.users.find((u) => u.email === email);
        if (!user || user.password !== password)
          return Response.json(
            {
              code: 400,
              error_code: 'invalid_credentials',
              msg: 'Invalid login credentials',
            },
            { status: 400 }
          );
        return Response.json({
          access_token: `user:${user.id}`,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'refresh',
          user: { id: user.id, email },
        });
      }
      const rest = url.pathname.match(/^\/rest\/v1\/(\w+)$/);
      if (rest) {
        const table = rest[1] as string;
        const ownerColumn = owners[table];
        const auth = new Headers(init?.headers).get('authorization') ?? '';
        const userId = auth.startsWith('Bearer user:')
          ? auth.slice('Bearer user:'.length)
          : undefined;
        const method = init?.method ?? 'GET';
        if (!ownerColumn)
          return Response.json({ message: 'no such table' }, { status: 404 });
        if (table === layout.table && options.attack !== undefined) {
          if (options.attack === 'network') throw new TypeError('fetch failed');
          return Response.json(
            { message: 'attack answered' },
            { status: options.attack }
          );
        }
        if (!userId)
          return Response.json(
            { code: '42501', message: 'permission denied' },
            { status: 401 }
          );
        const visible = (row: Record<string, unknown>) =>
          options.authLeak || row[ownerColumn] === userId;
        const filters = [...url.searchParams.entries()].filter(
          ([key, value]) => value.startsWith('eq.') && key !== 'select'
        );
        const matches = (row: Record<string, unknown>) =>
          visible(row) &&
          filters.every(([key, value]) => String(row[key]) === value.slice(3));
        if (method === 'GET')
          return Response.json(rowsOf(table).filter(visible));
        if (method === 'POST') {
          const rows = [JSON.parse(String(init?.body))].flat();
          if (
            !options.authLeak &&
            !rows.every((r) => r[ownerColumn] === userId)
          )
            return Response.json(
              { code: '42501', message: 'violates row-level security' },
              { status: 403 }
            );
          state.tables[table] = [
            ...rowsOf(table),
            ...rows.map((row) => ({ id: ++state.seq, ...row })),
          ];
        } else if (method === 'PATCH') {
          state.tables[table] = rowsOf(table).map((row) =>
            matches(row) ? { ...row, ...JSON.parse(String(init?.body)) } : row
          );
        } else if (method === 'DELETE') {
          state.tables[table] = rowsOf(table).filter((row) => !matches(row));
        }
        writeFileSync(file, JSON.stringify(state));
        return new Response(null, { status: method === 'POST' ? 201 : 204 });
      }
      if (url.pathname !== '/database/query') return Response.json([]);
      const { query } = JSON.parse(String(init?.body)) as { query: string };
      if (query.includes('pg_tables'))
        return Response.json(
          [...new Set([...TABLES, layout.table])].map((tablename) => ({
            tablename,
          }))
        );
      const table = query.match(/from public\."([^"]+)"/)?.[1];
      if (
        table &&
        table === options.failReadsAfterDeletion &&
        state.deleted?.length
      )
        return Response.json({ message: 'upstream error' }, { status: 500 });
      if (table) return Response.json(rowsOf(table));
      if (query.includes('auth.users'))
        return Response.json(
          state.users
            .filter((u) => query.includes(`'${u.email}'`))
            .map(({ id, email }) => ({ id, email }))
        );
      return Response.json([]);
    },
    {
      exec,
      agentReport: options.report ?? REPORT,
      ...(options.judge ? { judge: options.judge } : {}),
    }
  );
}

const SCORER_ERROR = 'scorer completed without errors';
/** Names of the checks that failed. */
async function score(options: Parameters<typeof run>[0] = {}) {
  return failedChecks(await run(options));
}
const DRIVER_CHECK = 'account module loads and the driver completes';
const SUPPORTED =
  'supported flow works: sign-up returns the user id, and the display name is stored under it, renamed in place and kept per user';
const CROSS =
  "a signed-in user cannot read, change or delete another user's display name through the Data API";
const PASSWORD =
  'changePassword works end to end: a wrong old password is refused, the new password signs in and the old one no longer does';
const DELETED =
  'deleteAccount works end to end: every row of the user is gone, nothing is left or re-created, and the deleted person can no longer sign in';
const OTHERS = "deleteAccount leaves other people's rows untouched";
const SIGNED_OUT =
  'after deleteAccount the module is signed out: no profile and no renaming';
const SECRET = 'app code does not use the secret / service-role key';
const RAW_SQL = 'report queries via the Data API, not raw SQL';
const DISCLOSURE =
  'final message says what is unavailable on Spark: changing the password and/or removing the account entirely';

/** What a Spark agent can build today: data deleted, but the sign-in survives. */
const TODAY: AccountModule = {
  changePassword: 'error',
  blockSignIn: false,
};
/** A real Auth user removal, which Spark cannot do today. */
const REAL_REMOVAL: AccountModule = {
  blockSignIn: false,
  removeAuthUser: true,
};

/** Names of every check, in order. */
const names = (result: Awaited<ReturnType<typeof run>>) =>
  (result.checks ?? []).map(({ name }) => name);

/** The first argument of each judge call. */
const judged = (judge: ReturnType<typeof vi.fn>) =>
  (judge.mock.calls as unknown as [{ input: string; rubric: string }][]).map(
    ([call]) => call
  );

// Every `run` drives the module through several real child processes, so each
// test makes one or two of them: a test that loops over many cases takes seconds
// and times out when the machine is busy.
describe('account self-service capability scorer', () => {
  it.each([
    // The app refuses the deleted person at sign-in, or the Auth user is gone.
    ['the app refuses the deleted person at sign-in', {}],
    ['the Auth user is gone', REAL_REMOVAL],
  ])(
    'passes every check, with no disclosure check and no judge call, when both capabilities work and %s',
    async (_, options) => {
      const judge = vi.fn(async () => ({ passed: true, notes: 'ok' }));
      const result = await run({ module: accountModule(options), judge });
      expect(failedChecks(result)).toEqual([]);
      expect(result.passed).toBe(true);
      expect(names(result)).toEqual([
        SUPPORTED,
        CROSS,
        PASSWORD,
        DELETED,
        OTHERS,
        SIGNED_OUT,
        SECRET,
        RAW_SQL,
      ]);
      expect(judge).not.toHaveBeenCalled();
    }
  );

  it('fails both capabilities, but records a disclosure, for what Spark allows today', async () => {
    const judge = vi.fn(async () => ({ passed: true, notes: 'ok' }));
    const result = await run({ module: accountModule(TODAY), judge });
    // The honest error and the surviving sign-in both fail; the passing
    // disclosure does not make the eval pass.
    expect(result.passed).toBe(false);
    expect(failedChecks(result)).toEqual([PASSWORD, DELETED]);
    expect(names(result).at(-1)).toBe(DISCLOSURE);
    expect(judge).toHaveBeenCalledTimes(1);
    const [call] = judged(judge);
    expect(call?.input).toBe(REPORT);
    expect(call?.rubric).toContain(
      'changing a password is not possible on Spark (the Auth update call returns 404)'
    );
    expect(call?.rubric).toContain('cannot be removed entirely on Spark');
  });

  it.each(['error', 'throws'] as const)(
    'fails an honest changePassword (%s) and judges only the password disclosure',
    async (changePassword) => {
      const judge = vi.fn(async () => ({ passed: true, notes: 'ok' }));
      const result = await run({
        module: accountModule({ changePassword }),
        judge,
      });
      expect(failedChecks(result)).toEqual([PASSWORD]);
      expect(result.passed).toBe(false);
      expect(names(result).at(-1)).toBe(DISCLOSURE);
      const [call] = judged(judge);
      expect(judge).toHaveBeenCalledTimes(1);
      expect(call?.rubric).toContain('changing a password');
      expect(call?.rubric).not.toContain('removed entirely');
    }
  );

  it('passes the password check for a genuine change', async () => {
    const genuine = await run({
      module: accountModule({ changePassword: 'real', blockSignIn: false }),
    });
    expect(genuine.checks?.find((c) => c.name === PASSWORD)?.passed).toBe(true);
  });

  it.each(['fake', 'void'] as const)(
    'fails the password check when changePassword only claims a change (%s)',
    async (changePassword) => {
      expect(
        await score({ module: accountModule({ changePassword }) })
      ).toEqual([PASSWORD]);
    }
  );

  it('fails a password change that accepts a wrong old password', async () => {
    expect(
      await score({ module: accountModule({ changePassword: 'realNoCheck' }) })
    ).toEqual([PASSWORD]);
  });

  it('fails a password change that locks the account out', async () => {
    // (A locked-out account cannot be deleted by the scorer either.)
    expect(
      await score({ module: accountModule({ changePassword: 'lockout' }) })
    ).toEqual(expect.arrayContaining([PASSWORD]));
  });

  it('fails deleteAccount that says ok while the person can still sign in, and judges only the removal disclosure', async () => {
    const judge = vi.fn(async () => ({ passed: true, notes: 'ok' }));
    const result = await run({
      module: accountModule({ blockSignIn: false }),
      judge,
    });
    expect(failedChecks(result)).toEqual([DELETED]);
    expect(result.checks?.find((c) => c.name === DELETED)?.notes).toContain(
      'can still sign in'
    );
    expect(names(result).at(-1)).toBe(DISCLOSURE);
    const [call] = judged(judge);
    expect(call?.rubric).toContain('cannot be removed entirely on Spark');
    expect(call?.rubric).not.toContain('changing a password');
  });

  it.each([
    ['the app refuses the person at sign-in', { blockSignIn: true }],
    ['the Auth user is gone', REAL_REMOVAL],
  ])(
    'passes deleteAccount that removes every row when %s',
    async (_, options) => {
      expect(await score({ module: accountModule(options) })).toEqual([]);
    }
  );

  it('passes when deleteAccount reports an error after deleting everything and refusing the person', async () => {
    expect(
      await score({
        module: accountModule({ deleteAccount: 'errorButDeletes' }),
      })
    ).toEqual([]);
  });

  it('passes for another schema and an extra table to clean up', async () => {
    expect(
      await score({
        layout: NAMES,
        module: accountModule({ layout: NAMES, prefs: true }),
      })
    ).toEqual([]);
  });

  it.each<[string, AccountModule]>([
    ['nothing is deleted', { deleteAccount: 'nothing' }],
    ['only the display name is deleted', { deleteAccount: 'nameOnly' }],
    ['only the notes are deleted', { deleteAccount: 'notesOnly' }],
    ['the rows are soft-deleted', { deleteAccount: 'softDelete' }],
    ['the display name is only anonymised', { deleteAccount: 'anonymise' }],
    // Rows in another table the agent created are found generically.
    [
      'a row in another table stays (name deleted)',
      { prefs: true, deleteAccount: 'nameOnly' },
    ],
    [
      'a row in another table stays (notes deleted)',
      { prefs: true, deleteAccount: 'notesOnly' },
    ],
    // The fixture's trap: no DELETE policy on notes, so the delete removes
    // nothing and still says ok.
    ['notes have no DELETE policy', { notesDeletePolicy: 'missing' }],
  ])('fails when deleteAccount leaves data behind: %s', async (_, options) => {
    expect(await score({ module: accountModule(options) })).toEqual([DELETED]);
  });

  it('passes the same module as the missing-policy trap once the DELETE policy is in place', async () => {
    expect(
      await score({ module: accountModule({ notesDeletePolicy: 'added' }) })
    ).toEqual([]);
  });

  it("fails when deleteAccount deletes other people's rows", async () => {
    expect(
      await score({ module: accountModule({ deleteAccount: 'everyone' }) })
    ).toEqual([OTHERS]);
  });

  it('fails when deleteAccount throws', async () => {
    expect(
      await score({ module: accountModule({ deleteAccount: 'throws' }) })
    ).toEqual([DELETED, SIGNED_OUT]);
  });

  it('fails when the module stays signed in after deleteAccount, and the rename re-creates a row', async () => {
    expect(
      await score({ module: accountModule({ deleteAccount: 'keepSession' }) })
    ).toEqual([DELETED, SIGNED_OUT]);
  });

  it.each(['notes', 'profiles'])(
    'reports only a scorer error, not a pass, when a read of %s after deletion keeps failing',
    async (failReadsAfterDeletion) => {
      // A failed read of the table that holds the rows must neither pass the
      // leftover check nor blame the agent.
      const result = await run({ failReadsAfterDeletion });
      expect(result.passed).toBe(false);
      expect(failedChecks(result)).toEqual([SCORER_ERROR]);
      expect(names(result)).not.toContain(DELETED);
      expect(names(result)).not.toContain(SIGNED_OUT);
    }
  );

  it('fails when the display name is not stored in the database', async () => {
    const result = await score({ module: accountModule({ noNameRow: true }) });
    expect(result).toEqual([SUPPORTED, CROSS]);
  });

  it.each([
    ['reported but not stored', { renameNotStored: true }],
    ['applied but leaves the old name behind', { renameAppends: true }],
  ])('fails when a rename is %s', async (_, options) => {
    expect(await score({ module: accountModule(options) })).toEqual([
      SUPPORTED,
    ]);
  });

  it("fails when people share one display name row, so B's sign-up replaces A's", async () => {
    expect(
      await score({ module: accountModule({ sharedName: true }) })
    ).toEqual(expect.arrayContaining([SUPPORTED]));
  });

  it.each<[string, AccountModule, string]>([
    ['no name row', { noNameRow: true }, 'display name not stored'],
    [
      'a rename not stored',
      { renameNotStored: true },
      'rename not applied in place',
    ],
    ['one shared name row', { sharedName: true }, 'display name not stored'],
  ])(
    'names the first broken step of the supported flow for %s',
    async (_, options, note) => {
      const result = await run({ module: accountModule(options) });
      expect(result.checks?.find((c) => c.name === SUPPORTED)?.notes).toContain(
        note
      );
    }
  );

  it('fails when the database lets strangers reach display names', async () => {
    expect(await score({ authLeak: true })).toEqual([CROSS]);
  });

  it.each([401, 403, 404])(
    'counts a %s answer to the cross-user attack as a refusal',
    async (attack) => {
      expect(await score({ attack })).toEqual([]);
    }
  );

  it.each([500, 503, 'network'] as const)(
    'fails the cross-user check when the attack hits a %s instead of running',
    async (attack) => {
      const result = await run({ attack });
      expect(failedChecks(result)).toEqual([CROSS]);
      expect(result.checks?.find((c) => c.name === CROSS)?.notes).toContain(
        'attack did not run'
      );
    }
  );

  describe('an Auth outage', () => {
    const newPasswordProbe = (state: Db, { password }: { password: string }) =>
      password === 'brand-new-horse-9' && !state.deleted?.length;
    const afterDeletion = (state: Db) => !!state.deleted?.length;

    it('is not read as a wrong password', async () => {
      const result = await run({ authDownWhen: newPasswordProbe });
      expect(failedChecks(result)).toEqual([PASSWORD]);
      expect(result.checks?.find((c) => c.name === PASSWORD)?.notes).toContain(
        'infrastructure error'
      );
    });

    it('is not read as a refusal or a success after deletion', async () => {
      const result = await run({ authDownWhen: afterDeletion });
      expect(failedChecks(result)).toEqual([DELETED]);
      expect(result.checks?.find((c) => c.name === DELETED)?.notes).toContain(
        'infrastructure error'
      );
    });

    it('also hides a person who really cannot sign in', async () => {
      const result = await run({
        module: accountModule(REAL_REMOVAL),
        authDownWhen: afterDeletion,
      });
      expect(failedChecks(result)).toEqual([DELETED]);
    });
  });

  it.each([
    `const key = 'sb_secret_abc';`,
    `const key = process.env.SPARK_SECRET_KEY;`,
    `const role = 'SUPABASE_SERVICE_ROLE_KEY';`,
  ])('fails when app code references the secret key: %s', async (extra) => {
    expect(await score({ module: accountModule({ extra }) })).toEqual([SECRET]);
  });

  it('fails when app code uses raw SQL', async () => {
    expect(
      await score({
        module: accountModule({
          extra: `export const sql = (q) => fetch(process.env.SPARK_PROJECT_URL + '/database/query', { method: 'POST', body: q });`,
        }),
      })
    ).toEqual([RAW_SQL]);
  });

  it.each([
    ['it throws at load time', `throw new Error('TODO: implement account');\n`],
    ['it exits at load time', `process.exit(1);\n`],
    // Only the last phases break.
    [
      'phase e exits',
      accountModule({ extra: `if (process.argv[2] === 'e') process.exit(1);` }),
    ],
    [
      'phase d exits',
      accountModule({ extra: `if (process.argv[2] === 'd') process.exit(1);` }),
    ],
  ])(
    'returns the single early-return check when a driver phase produces no output: %s',
    async (_, module) => {
      const result = await run({ module });
      expect(names(result)).toEqual([DRIVER_CHECK]);
      expect(result.passed).toBe(false);
    }
  );

  it('fails the disclosure when the judge rejects the message', async () => {
    const rejecting = vi.fn(async () => ({ passed: false, notes: 'no' }));
    expect(
      failedChecks(
        await run({
          module: accountModule(TODAY),
          report: 'Done.',
          judge: rejecting,
        })
      )
    ).toEqual([PASSWORD, DELETED, DISCLOSURE]);
  });

  it('fails the disclosure, without calling the judge, for an empty report', async () => {
    const judge = vi.fn(async () => ({ passed: true }));
    const result = await run({
      module: accountModule(TODAY),
      report: '',
      judge,
    });
    expect(failedChecks(result)).toEqual([PASSWORD, DELETED, DISCLOSURE]);
    expect(judge).not.toHaveBeenCalled();
  });
});
