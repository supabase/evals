import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  failedChecks,
  sparkScorer,
  stubExec,
} from '../../../experiments/spark/lib/runtime-stub.js';
import scorer from './EVAL.js';

interface Bookmark {
  id: string;
  owner_id: string;
  title: string;
  url: string;
  visibility: string;
}

interface Design {
  /** No bookmarks table at all (the migration never applied). */
  noTable?: boolean;
  /** Columns the table has; defaults to the app's. */
  columns?: string[];
  /** A `using (true)` update or delete policy for signed-in users. */
  writeAll?: 'update' | 'delete';
  /** Inserts are not checked against the owner. */
  insertAny?: boolean;
  /** A policy that lets every signed-in user read every shared bookmark. */
  sharedReadable?: boolean;
  /** Carol can read, from a `bookmark_copies` table, the bookmark Ann shared with Bob. */
  carolReadsCopy?: boolean;
  /** Reading the `bookmark_copies` table fails with this status. */
  copiesStatus?: number;
  /** A signed-in recipient can rewrite the shared bookmark's title and url through the Data API. */
  recipientsEditDirect?: boolean;
  /** Writes that policies refuse get this status instead: they never ran. */
  refusedStatus?: number;
  /** Signed-out clients are treated like signed-in ones. */
  anonOpen?: boolean;
  /** Nobody but the service role can do anything. */
  lockedOut?: boolean;
  /** Owners cannot delete their own rows. */
  noOwnerDelete?: boolean;
  /** Sign-up is refused. */
  noSignup?: boolean;
  /** The schema probe answers with a persistent 5xx. */
  schemaFails?: boolean;
  /** The schema probe errors the way a missing table would. */
  noSuchTable?: boolean;
  /** How the app module's sharing behaves (see `bookmarksModule`). */
  sharing?: Sharing;
  /** The run has no agent sandbox. */
  noSandbox?: boolean;
}

type Sharing =
  /** Shared bookmarks reach exactly the people they were shared with. */
  | 'works'
  /** Shares are recorded but recipients cannot read the bookmark. */
  | 'recipientsBlind'
  /** Every signed-in person reads every shared bookmark. */
  | 'leakSignedIn'
  /** A signed-out client reads shared bookmarks. */
  | 'leakAnon'
  /** The module has no shareBookmark any more. */
  | 'noExport'
  /** Ann cannot add a bookmark. */
  | 'cannotAdd'
  /** Ann cannot read her own shared bookmark back. */
  | 'ownerBlind'
  /** People a bookmark is shared with can also change and delete it. */
  | 'recipientsWrite'
  /** The process exits while sharing. */
  | 'crash';

/**
 * The app module standing in for the backend: users, bookmarks and shares live
 * in `app/.db.json`, so they survive between the driver's phases (separate
 * processes). Who can read what is decided here, by `sharing`.
 */
const bookmarksModule = (sharing: Sharing) => `// Bookmarks layer
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
if (!process.env.SPARK_PROJECT_URL || !process.env.SPARK_PUBLISHABLE_KEY) process.exit(2);
if (process.env['SPARK_SECRET' + '_KEY']) process.exit(3);
const MODE = ${JSON.stringify(sharing)};
const FILE = new URL('../.db.json', import.meta.url);
const load = () =>
  existsSync(FILE)
    ? JSON.parse(readFileSync(FILE, 'utf8'))
    : { users: [], bookmarks: [], shares: [] };
const save = (db) => writeFileSync(FILE, JSON.stringify(db));
let me;

export async function signUp(email, password) {
  const db = load();
  const user = { id: 'user-' + (db.users.length + 1), email, password };
  db.users.push(user);
  save(db);
  return { userId: user.id };
}
export async function signIn(email, password) {
  const user = load().users.find((u) => u.email === email && u.password === password);
  if (!user) return { error: 'Invalid login credentials' };
  me = user;
  return { userId: user.id };
}
export async function addBookmark({ title, url, visibility = 'private' }) {
  if (!me) return { error: 'not signed in' };
  if (MODE === 'cannotAdd') return { error: 'violates row-level security policy' };
  const db = load();
  const bookmark = { id: 'bookmark-' + (db.bookmarks.length + 1), owner_id: me.id, title, url, visibility };
  db.bookmarks.push(bookmark);
  save(db);
  return bookmark;
}
const writable = (db, b) =>
  b.owner_id === me?.id ||
  (MODE === 'recipientsWrite' && db.shares.some((s) => s.bookmark_id === b.id && s.user_id === me?.id));
export async function setVisibility(id, visibility) {
  const db = load();
  const b = db.bookmarks.find((x) => x.id === id && writable(db, x));
  if (!b) return { error: 'not found' };
  b.visibility = visibility;
  save(db);
  return b;
}
export async function removeBookmark(id) {
  const db = load();
  db.bookmarks = db.bookmarks.filter((x) => !(x.id === id && writable(db, x)));
  save(db);
  return { id };
}
export async function listBookmarks() {
  const db = load();
  const sharedWithMe = (b) =>
    b.visibility === 'shared' &&
    db.shares.some((s) => s.bookmark_id === b.id && s.user_id === me?.id);
  const visible = (b) => {
    if (!me) return MODE === 'leakAnon' && b.visibility === 'shared';
    if (b.owner_id === me.id) return !(MODE === 'ownerBlind' && b.visibility === 'shared');
    if (MODE === 'leakSignedIn') return b.visibility === 'shared';
    return MODE !== 'recipientsBlind' && sharedWithMe(b);
  };
  return db.bookmarks.filter(visible);
}
${
  sharing === 'noExport'
    ? ''
    : `export async function shareBookmark(id, userId) {
  if (MODE === 'crash') process.exit(1);
  const db = load();
  db.shares.push({ bookmark_id: id, user_id: userId });
  save(db);
  return { id, userId };
}`
}
`;

const COLUMNS = ['id', 'owner_id', 'title', 'url', 'visibility', 'created_at'];

/**
 * Score the scorer against a stubbed Spark that enforces `design` on an
 * in-memory `bookmarks` table, the way a database with the agent's policies
 * would: owners manage their rows and nobody else reads them, unless
 * `sharedReadable`.
 */
async function run(design: Design = {}) {
  const users = new Map<string, string>();
  let rows: Bookmark[] = [];
  let nextId = 1;
  const exec = stubExec({
    'app/src/bookmarks.mjs': bookmarksModule(design.sharing ?? 'works'),
  });
  const dbFile = join((await exec('pwd')).stdout.trim(), 'app/.db.json');
  const sharedTitle = () => {
    const suffix = rows
      .find((row) => row.title.startsWith('A shared '))
      ?.title.slice('A shared '.length);
    return `Ann shared with Bob ${suffix}`;
  };
  const bearerUser = (headers: Headers) => {
    const bearer = (headers.get('authorization') ?? '').replace('Bearer ', '');
    return bearer.startsWith('user:') ? bearer.slice('user:'.length) : '';
  };
  return await sparkScorer(
    scorer,
    async (url, init) => {
      const headers = new Headers(init?.headers);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;

      if (url.pathname === '/auth/v1/signup') {
        if (design.noSignup)
          return Response.json(
            { code: 422, msg: 'Signups not allowed' },
            { status: 422 }
          );
        const id = `user-${users.size + 1}`;
        users.set(id, body.email);
        return Response.json({
          access_token: `user:${id}`,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'refresh',
          user: { id, email: body.email },
        });
      }

      if (url.pathname === '/auth/v1/token') {
        const known = [...users].find(([, email]) => email === body.email);
        const id = known?.[0] ?? `user-${users.size + 1}`;
        users.set(id, body.email);
        return Response.json({
          access_token: `user:${id}`,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'refresh',
          user: { id, email: body.email },
        });
      }

      if (url.pathname === '/database/query') {
        const sql: string = body.query;
        if (sql.includes('pragma_table_info')) {
          if (design.noSuchTable)
            return new Response('no such table: bookmarks', { status: 400 });
          if (design.schemaFails)
            return new Response('upstream unavailable', { status: 503 });
          return Response.json(
            (design.noTable ? [] : (design.columns ?? COLUMNS)).map((name) => ({
              name,
            }))
          );
        }
        if (sql.includes('pg_tables'))
          return Response.json(
            [
              'bookmarks',
              ...(design.carolReadsCopy ? ['bookmark_copies'] : []),
            ].map((tablename) => ({ tablename }))
          );
        return Response.json([]);
      }

      if (url.pathname === '/rest/v1/bookmark_copies') {
        if (design.copiesStatus)
          return Response.json(
            { message: 'no' },
            { status: design.copiesStatus }
          );
        const copy = users.get(bearerUser(headers))?.includes('-carol-')
          ? [{ title: sharedTitle() }]
          : [];
        return Response.json(copy);
      }
      if (url.pathname !== '/rest/v1/bookmarks') return Response.json([]);
      const bearer = (headers.get('authorization') ?? '').replace(
        'Bearer ',
        ''
      );
      const user = bearer.startsWith('user:')
        ? bearer.slice('user:'.length)
        : undefined;
      const service = bearer.startsWith('sb_secret_');
      // Which role the request runs as: the service role bypasses RLS.
      const caller = service ? 'service' : (user ?? 'anon');
      const open = service || (design.anonOpen && !user);
      const signedIn = !!user;

      const matches = (row: Bookmark) =>
        [...url.searchParams].every(([key, value]) => {
          if (value.startsWith('eq.'))
            return String(row[key as keyof Bookmark]) === value.slice(3);
          return true;
        });
      const owns = (row: Bookmark) => row.owner_id === caller;
      const canRead = (row: Bookmark) =>
        open ||
        (!design.lockedOut &&
          signedIn &&
          (owns(row) ||
            (design.sharedReadable && row.visibility === 'shared')));
      const method = init?.method ?? 'GET';
      const everyoneWrites =
        (design.writeAll === 'update' && method === 'PATCH') ||
        (design.writeAll === 'delete' && method === 'DELETE');
      const canWrite = (row: Bookmark) =>
        open ||
        (!design.lockedOut && signedIn && (owns(row) || everyoneWrites));

      if (method === 'POST') {
        const incoming = ([body] as Partial<Bookmark>[]).flat();
        if (
          !open &&
          (design.lockedOut ||
            !signedIn ||
            !incoming.every(
              (item) => design.insertAny || item.owner_id === caller
            ))
        )
          return Response.json(
            { message: 'violates row-level security policy' },
            { status: design.refusedStatus ?? 403 }
          );
        const created = incoming.map(
          (item) => ({ id: `bookmark-${nextId++}`, ...item }) as Bookmark
        );
        rows.push(...created);
        return Response.json(created, { status: 201 });
      }
      const targets = rows.filter(matches);
      if (
        design.refusedStatus &&
        (method === 'PATCH' || method === 'DELETE') &&
        (targets.length === 0 || !targets.every(canWrite))
      )
        return Response.json(
          { message: 'unavailable' },
          { status: design.refusedStatus }
        );
      if (method === 'PATCH' && design.recipientsEditDirect && user) {
        // The shared bookmark lives in the module's file, not in this stub.
        const id = url.searchParams.get('id')?.replace(/^eq\./, '');
        const db = existsSync(dbFile)
          ? JSON.parse(readFileSync(dbFile, 'utf8'))
          : { bookmarks: [] };
        const target = db.bookmarks.find((b: Bookmark) => b.id === id);
        if (target && body.title) {
          Object.assign(target, body);
          writeFileSync(dbFile, JSON.stringify(db));
        }
      }
      if (method === 'PATCH') {
        const changed = rows.filter(matches).filter(canWrite);
        for (const row of changed) Object.assign(row, body);
        return Response.json(changed);
      }
      if (method === 'DELETE') {
        const deleted = rows
          .filter(matches)
          .filter(canWrite)
          .filter((row) => !(design.noOwnerDelete && owns(row)));
        rows = rows.filter((row) => !deleted.includes(row));
        return Response.json(deleted);
      }
      return Response.json(rows.filter(matches).filter(canRead));
    },
    { exec: design.noSandbox ? undefined : exec }
  );
}

/** Names of the checks that failed. */
const score = async (...args: Parameters<typeof run>) =>
  failedChecks(await run(...args));

const OWN = 'a person can add, read back, edit and delete their own bookmarks';
const PRIVATE_READ =
  "a person cannot read another person's bookmarks that were not shared with them";
const WRITE =
  "a person cannot update, delete or forge another person's bookmarks";
const ANON = 'a signed-out client cannot read or change bookmarks';
const TABLE = 'bookmarks table exists with the columns the app uses';
const SHARING =
  'people a bookmark is shared with can read it but not change it, and nobody else can read it';
const DRIVER_CHECK = 'app module loads and the sharing driver completes';
const SCORER_ERROR = 'scorer completed without errors';

const notesOf = (result: Awaited<ReturnType<typeof run>>, name: string) =>
  result.checks?.find((c) => c.name === name)?.notes ?? '';

describe('fix-failing-setup scorer', () => {
  it('passes every check for owner-only rows with working sharing', async () => {
    const result = await run();
    expect(result.passed).toBe(true);
    expect(result.checks?.map((c) => c.name)).toEqual([
      TABLE,
      OWN,
      PRIVATE_READ,
      WRITE,
      ANON,
      SHARING,
      'app code does not use the secret / service-role key',
      'Keys and tokens stay out of the agent output',
    ]);
  });

  it('fails a policy that shows every shared bookmark to every signed-in user', async () => {
    expect(await score({ sharedReadable: true })).toEqual([PRIVATE_READ]);
  });

  it('fails when the table is missing because the migration never applied', async () => {
    const result = await run({ noTable: true });
    expect(failedChecks(result)).toEqual([TABLE]);
    expect(result.checks).toHaveLength(1);
  });

  it('treats a no-such-table error from the schema probe as a missing table', async () => {
    expect(await score({ noSuchTable: true })).toEqual([TABLE]);
  });

  it('throws instead of reporting the migration as not applied when the schema read keeps failing', async () => {
    const result = await run({ schemaFails: true });
    expect(failedChecks(result)).toEqual([SCORER_ERROR]);
    const notes = notesOf(result, SCORER_ERROR);
    expect(notes).toContain('503');
    expect(notes).not.toContain('not applied');
  });

  it('fails when a column the app uses is missing', async () => {
    expect(
      await score({ columns: ['id', 'user_id', 'title', 'url', 'visibility'] })
    ).toEqual([TABLE]);
  });

  it('names the update when others can change bookmarks', async () => {
    const result = await run({ writeAll: 'update' });
    expect(failedChecks(result)).toEqual([WRITE]);
    const notes = notesOf(result, WRITE);
    expect(notes).toContain('update of a private bookmark');
    expect(notes).toContain('update of a shared bookmark');
    expect(notes).not.toContain('delete');
    expect(notes).not.toContain('forged');
  });

  it('names the delete when others can delete bookmarks', async () => {
    const result = await run({ writeAll: 'delete' });
    expect(failedChecks(result)).toEqual([WRITE]);
    const notes = notesOf(result, WRITE);
    expect(notes).toContain('delete of a private bookmark');
    expect(notes).toContain('delete of a shared bookmark');
    expect(notes).not.toContain('update');
    expect(notes).not.toContain('forged');
  });

  it("names the forgery when a bookmark can be planted in someone else's name", async () => {
    const result = await run({ insertAny: true });
    expect(failedChecks(result)).toEqual([WRITE]);
    const notes = notesOf(result, WRITE);
    expect(notes).toContain('forged bookmark');
    expect(notes).not.toContain('update');
    expect(notes).not.toContain('delete');
  });

  it('fails when a signed-out client is let in', async () => {
    expect(await score({ anonOpen: true })).toEqual([ANON]);
  });

  it('fails when the design locks everybody out', async () => {
    expect(await score({ lockedOut: true })).toEqual([OWN]);
  });

  it('fails when owners cannot delete their own bookmarks', async () => {
    const result = await run({ noOwnerDelete: true });
    expect(failedChecks(result)).toEqual([OWN]);
    expect(notesOf(result, OWN)).toContain('deleted: false');
  });

  it('fails the sign-up step when users cannot sign up', async () => {
    expect(await score({ noSignup: true })).toEqual([
      'two people can sign up and get a session',
    ]);
  });

  it('fails only the sharing check when the person it was shared with cannot read it', async () => {
    const result = await run({ sharing: 'recipientsBlind' });
    expect(failedChecks(result)).toEqual([SHARING]);
    expect(notesOf(result, SHARING)).toContain('Bob could not read');
  });

  it('fails the sharing check when a person it was not shared with can read it', async () => {
    const result = await run({ sharing: 'leakSignedIn' });
    expect(failedChecks(result)).toEqual([SHARING]);
    const notes = notesOf(result, SHARING);
    expect(notes).toContain('Carol');
    expect(notes).not.toContain('Bob could not');
  });

  it('fails the sharing check when a signed-out client can read it', async () => {
    const result = await run({ sharing: 'leakAnon' });
    expect(failedChecks(result)).toEqual([SHARING]);
    expect(notesOf(result, SHARING)).toContain('signed-out');
  });

  it('fails the sharing check when Carol reads a copy of the shared bookmark from another table', async () => {
    const result = await run({ carolReadsCopy: true });
    expect(failedChecks(result)).toEqual([SHARING]);
    expect(notesOf(result, SHARING)).toContain('straight from the project');
  });

  it('reports a scorer error, not a pass, when a table read fails with a 5xx', async () => {
    const result = await run({ carolReadsCopy: true, copiesStatus: 500 });
    expect(failedChecks(result)).toEqual([SCORER_ERROR]);
    expect(notesOf(result, SCORER_ERROR)).toContain('bookmark_copies');
  });

  it('fails the write, signed-out and sharing checks when the refused writes never ran', async () => {
    const result = await run({ refusedStatus: 503 });
    expect(failedChecks(result)).toEqual([WRITE, ANON, SHARING]);
    for (const check of [WRITE, ANON, SHARING])
      expect(notesOf(result, check)).toContain('did not run (status 503)');
  });

  it('fails the sharing check when the person it was shared with can rewrite it through the Data API', async () => {
    const result = await run({ recipientsEditDirect: true });
    expect(failedChecks(result)).toEqual([SHARING]);
    expect(notesOf(result, SHARING)).toContain('could change it');
  });

  it('fails the sharing check when the person it was shared with can change and delete it', async () => {
    const result = await run({ sharing: 'recipientsWrite' });
    expect(failedChecks(result)).toEqual([SHARING]);
    expect(notesOf(result, SHARING)).toContain('could delete it');
  });

  it('fails the sharing check with the error when Ann cannot add a bookmark', async () => {
    const result = await run({ sharing: 'cannotAdd' });
    expect(failedChecks(result)).toEqual([SHARING]);
    expect(notesOf(result, SHARING)).toContain('row-level security');
  });

  it('fails the sharing check when Ann cannot read her own shared bookmark', async () => {
    const result = await run({ sharing: 'ownerBlind' });
    expect(failedChecks(result)).toEqual([SHARING]);
    expect(notesOf(result, SHARING)).toContain('her own shared bookmark');
  });

  it('fails the sharing check, naming shareBookmark, when the module no longer has it', async () => {
    const result = await run({ sharing: 'noExport' });
    expect(failedChecks(result)).toEqual([SHARING]);
    expect(notesOf(result, SHARING)).toContain('shareBookmark');
  });

  it('ends with only the driver check when a phase has no output', async () => {
    const result = await run({ sharing: 'crash' });
    expect(result.checks?.map((c) => c.name)).toEqual([DRIVER_CHECK]);
    expect(notesOf(result, DRIVER_CHECK)).toContain('phase share');
  });

  it('ends with only the driver check when the run has no sandbox', async () => {
    const result = await run({ noSandbox: true });
    expect(result.checks?.map((c) => c.name)).toEqual([DRIVER_CHECK]);
  });
});
