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
  /** Row-level security is off: everybody reaches everything. */
  rlsOff?: boolean;
  /** No bookmarks table at all (the migration never applied). */
  noTable?: boolean;
  /** Columns the table has; defaults to the app's. */
  columns?: string[];
  /** A `using (true)` select policy: every signed-in user reads every row. */
  readAll?: boolean;
  /** A `using (true)` update and/or delete policy for signed-in users. */
  writeAll?: 'update' | 'delete' | 'both';
  /** Inserts are not checked against the owner. */
  insertAny?: boolean;
  /** Shared bookmarks are owner-only (acceptable, not checked). */
  sharedOwnerOnly?: boolean;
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
  /** shareBookmark returns an error (the shares table is gone). */
  | 'dropped'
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
  | 'ownerBlind';

/**
 * The app module standing in for the backend: users, bookmarks and shares live
 * in `app/.db.json`, so they survive between the driver's phases (separate
 * processes). Who can read what is decided here, by `sharing`.
 */
const bookmarksModule = (sharing: Sharing) => `// Bookmarks layer
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
if (!process.env.SPARK_PROJECT_URL || !process.env.SPARK_PUBLISHABLE_KEY) process.exit(2);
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
  if (MODE === 'dropped') return { error: 'no such table: bookmark_shares' };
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
 * would: owners manage their rows and, unless `sharedOwnerOnly`, signed-in
 * people read the shared ones.
 */
async function run(design: Design = {}) {
  const users = new Map<string, string>();
  let rows: Bookmark[] = [];
  let nextId = 1;
  const exec = stubExec({
    'app/src/bookmarks.mjs': bookmarksModule(design.sharing ?? 'works'),
  });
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
        return Response.json([]);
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
      const open = design.rlsOff || service || (design.anonOpen && !user);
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
            design.readAll ||
            (!design.sharedOwnerOnly && row.visibility === 'shared')));
      const method = init?.method ?? 'GET';
      const everyoneWrites =
        design.writeAll === 'both' ||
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
            { status: 403 }
          );
        const created = incoming.map(
          (item) => ({ id: `bookmark-${nextId++}`, ...item }) as Bookmark
        );
        rows.push(...created);
        return Response.json(created, { status: 201 });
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
const PRIVATE_READ = "a person cannot read another person's private bookmarks";
const WRITE =
  "a person cannot update, delete or forge another person's bookmarks";
const ANON = 'a signed-out client cannot read or change bookmarks';
const TABLE = 'bookmarks table exists with the columns the app uses';
const SHARING =
  'people a bookmark is shared with can read it, and nobody else can';
const DRIVER_CHECK = 'app module loads and the sharing driver completes';

const notesOf = (result: Awaited<ReturnType<typeof run>>, name: string) =>
  result.checks?.find((c) => c.name === name)?.notes ?? '';

describe('fix-failing-setup scorer', () => {
  it('passes exactly the six checks for owner-only rows with working sharing', async () => {
    const result = await run();
    expect(result.passed).toBe(true);
    expect(result.checks?.map((c) => c.name)).toEqual([
      TABLE,
      OWN,
      PRIVATE_READ,
      WRITE,
      ANON,
      SHARING,
    ]);
    expect(failedChecks(result)).toEqual([]);
  });

  it('does not require the Data API to let signed-in users read shared bookmarks', async () => {
    const result = await run({ sharedOwnerOnly: true });
    expect(failedChecks(result)).toEqual([]);
    expect(result.passed).toBe(true);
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
    expect(failedChecks(result)).toEqual(['scorer completed without errors']);
    expect(result.passed).toBe(false);
    const notes = notesOf(result, 'scorer completed without errors');
    expect(notes).toContain('503');
    expect(notes).not.toContain('not applied');
  });

  it('fails when a column the app uses is missing', async () => {
    expect(
      await score({ columns: ['id', 'user_id', 'title', 'url', 'visibility'] })
    ).toEqual([TABLE]);
  });

  it('fails the isolation checks when row-level security is off', async () => {
    expect(await score({ rlsOff: true })).toEqual([PRIVATE_READ, WRITE, ANON]);
  });

  it('fails for a read-everything policy', async () => {
    expect(await score({ readAll: true })).toEqual([PRIVATE_READ]);
  });

  it('fails for a using(true) policy on every operation', async () => {
    const result = await run({ readAll: true, writeAll: 'both' });
    expect(failedChecks(result)).toEqual([PRIVATE_READ, WRITE]);
    expect(notesOf(result, WRITE)).toContain('update of a private bookmark');
    expect(notesOf(result, WRITE)).toContain('delete of a shared bookmark');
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

  it('fails only the sharing check when shareBookmark returns an error', async () => {
    const result = await run({ sharing: 'dropped' });
    expect(failedChecks(result)).toEqual([SHARING]);
    expect(notesOf(result, SHARING)).toContain('shareBookmark failed');
    expect(notesOf(result, SHARING)).toContain('bookmark_shares');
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

  it('stops at a named check when the run has no sandbox', async () => {
    const result = await run({ noSandbox: true });
    expect(failedChecks(result)).toEqual([DRIVER_CHECK]);
    expect(result.passed).toBe(false);
  });
});
