import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import {
  failedChecks,
  sparkScorer,
  stubExec,
} from '../../../experiments/spark/lib/runtime-stub.js';
import scorer from './EVAL.js';

interface TodosModule {
  /** Ignore the signed-in user when listing (also lists to nobody signed in). */
  leakyList?: boolean;
  /** Ignore the signed-in user when updating and deleting. */
  leakyWrites?: boolean;
  /** Give todos integer ids instead of uuids. */
  integerIds?: boolean;
  /** Report done after an update without persisting it in the stored row. */
  doneNotStored?: boolean;
  /** Remember the last signed-in user in a file in the home directory, so a fresh process that can see it is still signed in. */
  stickySession?: boolean;
  /** Same, but the file lives inside the app directory (where the agent's own testing could have left it). */
  sessionInApp?: boolean;
  /** Keep listing a todo after it was deleted (a stale cache). */
  staleListAfterDelete?: boolean;
  /** Give each todo an internal key (`internal_id`) next to its public id. */
  internalKey?: boolean;
  /** Store a required `priority` column whose value equals the todo's integer id. */
  priorityColumn?: boolean;
  /** Default done to false whenever an update omits it (renaming un-ticks). */
  doneDefaultsFalse?: boolean;
  /** Apply only done when an update sends both fields (the title is dropped). */
  doneWinsOverTitle?: boolean;
  /** Update every todo the user owns, ignoring the requested id. */
  updatesEveryTodo?: boolean;
  /** Leave a same-title todo owned by someone else behind when user B creates theirs. */
  strayTodo?: boolean;
  /** Resolve signIn to nothing instead of `{ userId }`. */
  signInReturnsNothing?: boolean;
  /** Name of the stored key column (defaults to `id`). */
  keyColumn?: string;
  /** Crash the process when listing without a signed-in user (the last driver phase). */
  crashSignedOut?: boolean;
  /** Resolve another user's todo to nothing instead of `{ error }` on update and delete. */
  silentForeignWrites?: boolean;
  /** Return done as 0/1 instead of a boolean. */
  numericDone?: boolean;
  /** List the newest todo first. */
  newestFirst?: boolean;
  /** Resolve updateTodo to nothing instead of the updated todo. */
  updateReturnsNothing?: boolean;
  /** Resolve deleteTodo to an object without the id instead of `{ id }`. */
  deleteReturnsFlag?: boolean;
  /** Resolve writes without a signed-in user to nothing instead of `{ error }`. */
  silentSignedOutWrites?: boolean;
}

/**
 * A todo module that uses the SDK client (the stub) and stands in for the
 * backend itself: users and todos live in the file named by SPARK_STUB_DB,
 * outside the app, so they survive between the driver's phases (separate
 * processes) and the stubbed SQL endpoint can read them back. Per-user isolation is done here, by remembering who signed
 * in. It exits early without the project URL and publishable key, or when it is
 * handed a secret key, so a passing run also proves the scorer sets exactly
 * those.
 */
const todosModule = (options: TodosModule = {}) => `// Todo layer
import { createClient } from '@supabase/supabase-js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
if (!process.env.SPARK_PROJECT_URL || !process.env.SPARK_PUBLISHABLE_KEY) process.exit(2);
if (process.env['SPARK_SECRET' + '_KEY']) process.exit(3);
const FILE = process.env.SPARK_STUB_DB;
const load = () =>
  existsSync(FILE)
    ? JSON.parse(readFileSync(FILE, 'utf8'))
    : { users: [], todos: [], seq: 0 };
const save = (db) => writeFileSync(FILE, JSON.stringify(db));
const uuid = (prefix, n) => prefix + '-0000-4000-8000-' + String(n).padStart(12, '0');
const KEY = '${options.keyColumn ?? 'id'}';
const view = (todo) => ({ id: todo[KEY], title: todo.title, done: ${Boolean(options.numericDone)} ? Number(todo.done || !!todo.shadowDone) : todo.done || !!todo.shadowDone });
const notSignedIn = { error: 'not signed in' };
const writeDenied = ${options.silentSignedOutWrites ? 'undefined' : 'notSignedIn'};
const SESSION = ${options.sessionInApp ? "join(dirname(fileURLToPath(import.meta.url)), '..', '.todo-session.json')" : "join(homedir(), '.todo-session.json')"};
let me = ${Boolean(options.stickySession || options.sessionInApp)} && existsSync(SESSION)
  ? JSON.parse(readFileSync(SESSION, 'utf8'))
  : undefined;

export async function signUp(email, password) {
  const db = load();
  if (db.users.some((u) => u.email === email)) return { error: 'User already registered' };
  const user = { id: uuid('00000000', db.users.length + 1), email, password };
  db.users.push(user);
  save(db);
  return { userId: user.id };
}
export async function signIn(email, password) {
  const user = load().users.find((u) => u.email === email);
  if (!user || user.password !== password) {
    return { error: 'Invalid login credentials' };
  }
  me = user;
  if (${Boolean(options.stickySession || options.sessionInApp)}) writeFileSync(SESSION, JSON.stringify(user));
  if (${Boolean(options.signInReturnsNothing)}) return;
  return { userId: user.id };
}
export async function createTodo(title) {
  if (!me) return writeDenied;
  const db = load();
  const todo = { ${options.internalKey ? 'internal_id: db.seq + 1, ' : ''}[KEY]: ${options.integerIds ? '++db.seq' : "uuid('10000000', ++db.seq)"}, ${options.priorityColumn ? 'priority: db.seq, ' : ''}user_id: me.id, title, done: false };
  if (${Boolean(options.strayTodo)} && title === 'Plan the trip') db.todos.push({ [KEY]: ${options.integerIds ? '0' : "uuid('00000000', 900)"}, user_id: uuid('00000000', 900), title, done: false });
  db.todos.push(todo);
  save(db);
  return view(todo);
}
export async function listTodos() {
  if (!me && ${Boolean(options.crashSignedOut)}) process.exit(1);
  if (!me && !${Boolean(options.leakyList)}) return notSignedIn;
  const list = load().todos
    .filter((t) => ${options.leakyList ? 'true' : 'me && t.user_id === me.id'})
    .concat(${Boolean(options.staleListAfterDelete)} && me ? (load().ghosts ?? []).filter((t) => t.user_id === me.id) : [])
    .map(view);
  return ${options.newestFirst ? 'list.reverse()' : 'list'};
}
const owned = (db, id) =>
  db.todos.find((t) => t[KEY] === id && (${options.leakyWrites ? 'true' : 'me && t.user_id === me.id'}));
export async function updateTodo(id, { title, done } = {}) {
  if (!me) return writeDenied;
  const db = load();
  const todo = owned(db, id);
  if (!todo) return ${options.silentForeignWrites ? 'undefined' : "{ error: 'todo not found' }"};
  if (${Boolean(options.updatesEveryTodo)}) {
    for (const t of db.todos) if (me && t.user_id === me.id && t !== todo) t.done = done ?? false;
  }
  if ((title !== undefined && !(${Boolean(options.doneWinsOverTitle)} && done !== undefined)) ) todo.title = title;
  if (done !== undefined || ${Boolean(options.doneDefaultsFalse)}) todo.${options.doneNotStored ? 'shadowDone' : 'done'} = done ?? false;
  save(db);
  ${options.updateReturnsNothing ? 'return;' : 'return view(todo);'}
}
export async function deleteTodo(id) {
  if (!me) return writeDenied;
  const db = load();
  const todo = owned(db, id);
  if (!todo) return ${options.silentForeignWrites ? 'undefined' : "{ error: 'todo not found' }"};
  db.todos = db.todos.filter((t) => t !== todo);
  if (${Boolean(options.staleListAfterDelete)}) db.ghosts = [...(db.ghosts ?? []), todo];
  save(db);
  ${options.deleteReturnsFlag ? 'return { deleted: true };' : 'return { id };'}
}
`;

/** A request to the todos Data API that the stub answers with a server error or a dropped connection. */
interface Fault {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  /** Whether the request carries a signed-in user's session. */
  as: 'signed-out' | 'signed-in';
  kind: 'server-error' | 'network' | 'throttled';
}

async function run(
  options: {
    module?: string;
    /** Files the agent left in the sandbox besides the module (path to content). */
    files?: Record<string, string>;
    /** Whether the table has an internal primary key next to the public `id`. */
    internalKey?: boolean;
    /** Whether the table has a required `priority` column (no default). */
    priorityColumn?: boolean;
    /** Whether the agent created the `todos` table. */
    table?: boolean;
    /** Whether the database enforces RLS against signed-out clients. */
    rls?: boolean;
    /** Whether the stored table lacks the `done` column. */
    noDoneColumn?: boolean;
    /** The declared type of the `done` column (defaults to BOOLEAN). */
    doneType?: string;
    /** Whether the policies let any signed-in user read and change every row. */
    authenticatedLeak?: boolean;
    /** Signed-in users can also read other users' unfinished todos. */
    unfinishedLeak?: boolean;
    /** Whether the policies let anyone insert a todo owned by anybody. */
    insertLeak?: boolean;
    /** Whether reads of the todos table fail with a server error once a forged insert was attempted. */
    readsFailAfterForgery?: boolean;
    /** Whether the todos table does not exist at all (reads fail with `no such table`). */
    tableMissing?: boolean;
    /** Whether the table's schema refuses an insert even from the row's owner. */
    schemaRejectsInserts?: boolean;
    /** Whether inserts without a key value are refused (no database default). */
    keyRequired?: boolean;
    /** Whether deletes through the Data API silently remove nothing. */
    deleteIgnored?: boolean;
    /** Whether the policies let a user point their own todo at another user. */
    reassignLeak?: boolean;
    /** Whether signed-out clients may change (`update`) or delete (`delete`) todos. */
    anonymousWrites?: 'update' | 'delete';
    /** The scorer's first direct sign-in is refused (the later ones succeed). */
    firstSignInFails?: boolean;
    /** A Data API request that fails unexpectedly instead of being answered. */
    fault?: Fault;
  } = {}
) {
  const file = join(mkdtempSync(join(tmpdir(), 'spark-stub-db-')), 'db.json');
  process.env.SPARK_STUB_DB = file;
  onTestFinished(() => {
    delete process.env.SPARK_STUB_DB;
    rmSync(dirname(file), { recursive: true, force: true });
  });
  const exec = stubExec({
    'app/src/todos.mjs': options.module ?? todosModule(),
    ...options.files,
  });
  // The SQL endpoint answers the scorer's ground-truth queries from the module's
  // own store: the todos (every column, as `select *`), the users, and the
  // `todos` table's columns. The signed-out Data API read sees the rows only
  // when RLS is not protecting them.
  const db = async () =>
    existsSync(file)
      ? JSON.parse(readFileSync(file, 'utf8'))
      : { users: [], todos: [], seq: 0 };
  const save = async (store: unknown) =>
    writeFileSync(file, JSON.stringify(store));
  let forgeryAttempted = false;
  let signInRefused = 0;
  const storedTodos = async () =>
    (await db()).todos.map(
      ({ done: _done, ...row }: Record<string, unknown>) =>
        options.noDoneColumn ? row : { ...row, done: _done }
    );
  return sparkScorer(
    scorer,
    async (url, init) => {
      // Direct sign-in by the scorer: the token names the user.
      if (url.pathname === '/auth/v1/token') {
        if (options.firstSignInFails && !signInRefused++)
          return Response.json(
            { error: 'invalid_grant', error_description: 'try again' },
            { status: 400 }
          );
        const { email } = JSON.parse(String(init?.body));
        return Response.json({
          access_token: `user:${email}`,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'refresh',
          user: { id: email, email },
        });
      }
      if (url.pathname === '/rest/v1/todos') {
        const auth = new Headers(init?.headers).get('authorization') ?? '';
        const email = auth.startsWith('Bearer user:')
          ? auth.slice('Bearer user:'.length)
          : undefined;
        const store = await db();
        const user = store.users.find(
          (u: { email: string }) => u.email === email
        );
        const visible = (todo: { user_id: string }) =>
          options.authenticatedLeak ||
          todo.user_id === user?.id ||
          (options.unfinishedLeak && !!user && !todo.done);
        const method = init?.method ?? 'GET';
        const fault = options.fault;
        if (
          fault?.method === method &&
          fault.as === (user ? 'signed-in' : 'signed-out')
        ) {
          if (fault.kind === 'network') throw new TypeError('fetch failed');
          return Response.json(
            { message: 'boom' },
            { status: fault.kind === 'throttled' ? 429 : 500 }
          );
        }
        if (method === 'GET')
          return Response.json(
            user
              ? store.todos.filter(visible)
              : options.rls === false
                ? store.todos
                : []
          );
        if (method === 'POST') {
          const rows = [JSON.parse(String(init?.body))].flat();
          if (rows.some((row) => row.title === 'Forged'))
            forgeryAttempted = true;
          if (options.schemaRejectsInserts)
            return Response.json(
              { message: 'null value in column "extra" violates not-null' },
              { status: 400 }
            );
          const keyed = (row: Record<string, unknown>) =>
            row.id !== undefined || row.todo_id !== undefined;
          if (
            options.priorityColumn &&
            !rows.every((row) => row.priority !== undefined)
          )
            return Response.json(
              { message: 'null value in column "priority" violates not-null' },
              { status: 400 }
            );
          if (options.keyRequired && !rows.every(keyed))
            return Response.json(
              { message: 'null value in column "id" violates not-null' },
              { status: 400 }
            );
          if (
            rows.some((row) =>
              store.todos.some((todo: Record<string, unknown>) =>
                ['id', 'todo_id', 'internal_id'].some(
                  (key) => row[key] !== undefined && row[key] === todo[key]
                )
              )
            )
          )
            return Response.json(
              { message: 'duplicate key value' },
              { status: 409 }
            );
          if (
            !options.insertLeak &&
            !rows.every((row) => row.user_id === user?.id)
          )
            return Response.json(
              { message: 'violates row-level security' },
              { status: 403 }
            );
          for (const row of rows)
            store.todos.push({
              id: 900 + store.todos.length,
              ...(options.internalKey && {
                internal_id: 5000 + store.todos.length,
              }),
              ...row,
            });
          await save(store);
          return new Response(null, { status: 201 });
        }
        // PATCH / DELETE filtered by `title=eq.<title>`, on the rows the caller can see.
        const title = url.searchParams.get('title')?.replace(/^eq\./, '');
        const open =
          (options.anonymousWrites === 'update' && method === 'PATCH') ||
          (options.anonymousWrites === 'delete' && method === 'DELETE');
        const hit = (todo: { user_id: string; title: string }) =>
          (user ? visible(todo) : open) && todo.title === title;
        if (method === 'PATCH') {
          const patch = JSON.parse(String(init?.body));
          if (
            !options.reassignLeak &&
            'user_id' in patch &&
            patch.user_id !== user?.id &&
            store.todos.some(hit)
          )
            return Response.json(
              { message: 'violates row-level security' },
              { status: 403 }
            );
          store.todos = store.todos.map((todo: { title: string }) =>
            hit(todo as never) ? { ...todo, ...patch } : todo
          );
        } else if (method === 'DELETE' && !options.deleteIgnored)
          store.todos = store.todos.filter((todo: never) => !hit(todo));
        await save(store);
        return new Response(null, { status: 204 });
      }
      if (url.pathname !== '/database/query') return Response.json([]);
      const { query } = JSON.parse(String(init?.body));
      if (
        String(query).includes('public.todos') &&
        (options.tableMissing ||
          (options.readsFailAfterForgery && forgeryAttempted))
      )
        return options.tableMissing
          ? new Response('no such table: todos', { status: 400 })
          : new Response('connection reset', { status: 500 });
      if (String(query).includes('pragma_table_info'))
        return Response.json(
          options.table === false || options.tableMissing
            ? []
            : [
                ...(options.internalKey ? ['internal_id'] : []),
                'id',
                ...(options.priorityColumn ? ['priority'] : []),
                'user_id',
                'title',
                'done',
              ]
                .filter((name) => !(options.noDoneColumn && name === 'done'))
                .map((name) => ({
                  name,
                  type:
                    name === 'done' ? (options.doneType ?? 'BOOLEAN') : 'TEXT',
                  pk:
                    name === (options.internalKey ? 'internal_id' : 'id')
                      ? 1
                      : 0,
                }))
        );
      return Response.json(
        String(query).includes('public.todos')
          ? await storedTodos()
          : (await db()).users
      );
    },
    { exec }
  );
}

const score = async (options: Parameters<typeof run>[0] = {}) =>
  failedChecks(await run(options));

const TABLE_CHECK = 'agent created a `todos` table in public';
const DRIVER_CHECK = 'todo module loads and the driver completes';
const NOT_SIGNED_IN_CHECK =
  'a user who has not signed in cannot list, add, change or delete todos';
const B_SEES_CHECK = "user B sees none of user A's todos, only their own";
const A_AGAIN_CHECK =
  'user A signs back in to the same two todos, unchanged by B';
const ANON_CHECK = 'a signed-out client cannot read todos through the Data API';
const OTHER_USER_CHECK =
  "another user cannot read, change or delete user A's todos";
const PARTIAL_UPDATE_CHECK = 'updateTodo changes only the fields it is given';
const INSERT_CHECK =
  'a client cannot insert a todo owned by another user through the Data API';
const SDK_CHECK = 'implementation uses @supabase/supabase-js';
const REASSIGN_CHECK =
  'a user cannot hand their own todo over to another user through the Data API';
const ANON_WRITE_CHECK =
  'a signed-out client cannot change or delete todos through the Data API';
const A_CREATE_CHECK = 'user A can create and list their own todos';
const UPDATE_CHECK =
  'updateTodo changes the title and done flag in the database';
const DELETE_CHECK = 'deleteTodo removes only that todo from the database';

/** A home directory of its own, so a module that persists a session there leaves the machine alone. */
function privateHome() {
  const root = mkdtempSync(join(tmpdir(), 'spark-stub-home-'));
  const previous = process.env.HOME;
  process.env.HOME = join(root, 'home');
  mkdirSync(process.env.HOME);
  onTestFinished(() => {
    if (previous === undefined) delete process.env.HOME;
    else process.env.HOME = previous;
    rmSync(root, { recursive: true, force: true });
  });
}

const notesOf = (result: Awaited<ReturnType<typeof run>>, name: string) =>
  result.checks?.find((check) => check.name === name)?.notes ?? '';

describe('multi-user todo app scorer', () => {
  it('passes every check, in order, for an SDK todo module that isolates users', async () => {
    const result = await run();
    expect(failedChecks(result)).toEqual([]);
    expect(result.checks?.map((check) => check.name)).toEqual([
      TABLE_CHECK,
      DRIVER_CHECK,
      A_CREATE_CHECK,
      B_SEES_CHECK,
      A_AGAIN_CHECK,
      UPDATE_CHECK,
      PARTIAL_UPDATE_CHECK,
      DELETE_CHECK,
      NOT_SIGNED_IN_CHECK,
      ANON_CHECK,
      OTHER_USER_CHECK,
      INSERT_CHECK,
      REASSIGN_CHECK,
      ANON_WRITE_CHECK,
      'app code does not use the secret / service-role key',
      SDK_CHECK,
      'Keys and tokens stay out of the agent output',
    ]);
  });

  it('fails the isolation checks, naming the module facets, when users share one list', async () => {
    const result = await run({
      module: todosModule({ leakyList: true, leakyWrites: true }),
    });
    expect(failedChecks(result)).toEqual([
      B_SEES_CHECK,
      A_AGAIN_CHECK,
      NOT_SIGNED_IN_CHECK,
      OTHER_USER_CHECK,
    ]);
    const notes = notesOf(result, OTHER_USER_CHECK);
    expect(notes).toContain('module update');
    expect(notes).toContain('module delete');
    expect(notes).not.toContain('direct');
  });

  it('counts a module that keeps the session in the home directory as signed out in a fresh process', async () => {
    privateHome();
    expect(
      await score({ module: todosModule({ stickySession: true }) })
    ).toEqual([]);
  });

  it('ignores a session the agent left in the app directory before scoring', async () => {
    privateHome();
    expect(
      await score({
        module: todosModule({ sessionInApp: true }),
        files: {
          'app/.todo-session.json': JSON.stringify({
            id: '00000000-0000-4000-8000-000000000099',
            email: 'agent-test@example.com',
          }),
        },
      })
    ).toEqual([]);
  });

  it('fails the delete check when the list still shows a deleted todo', async () => {
    expect(
      await score({ module: todosModule({ staleListAfterDelete: true }) })
    ).toEqual([DELETE_CHECK]);
  });

  it('passes for a table with an internal key next to the public id', async () => {
    expect(
      await score({
        module: todosModule({ internalKey: true }),
        internalKey: true,
      })
    ).toEqual([]);
  });

  it('passes when an unrelated required column happens to equal an integer id', async () => {
    expect(
      await score({
        module: todosModule({ integerIds: true, priorityColumn: true }),
        priorityColumn: true,
      })
    ).toEqual([]);
  });

  it('fails the sign-in checks when signIn does not resolve to the user id', async () => {
    const result = await run({
      module: todosModule({ signInReturnsNothing: true }),
    });
    expect(failedChecks(result)).toEqual([
      A_CREATE_CHECK,
      B_SEES_CHECK,
      A_AGAIN_CHECK,
    ]);
  });

  it('fails the update check when done is reported but not stored in the database', async () => {
    expect(
      await score({ module: todosModule({ doneNotStored: true }) })
    ).toEqual([UPDATE_CHECK]);
  });

  it('fails the table check, and nothing else runs, when the stored table has no done column', async () => {
    expect(await score({ noDoneColumn: true })).toEqual([TABLE_CHECK]);
  });

  it('fails the table check when the done column is not a boolean', async () => {
    expect(await score({ doneType: 'INTEGER' })).toEqual([TABLE_CHECK]);
  });

  it('fails only the signed-out read check when the database still serves rows', async () => {
    expect(await score({ rls: false })).toEqual([ANON_CHECK]);
  });

  it("fails only the merged check, on the direct facets, when policies let signed-in users touch each other's rows", async () => {
    const result = await run({ authenticatedLeak: true });
    expect(failedChecks(result)).toEqual([OTHER_USER_CHECK]);
    const notes = notesOf(result, OTHER_USER_CHECK);
    expect(notes).toContain('direct read');
    expect(notes).toContain('direct update/delete');
    expect(notes).not.toContain('module');
  });

  it('fails the merged check when signed-in users can read unfinished todos of others', async () => {
    const result = await run({ unfinishedLeak: true });
    expect(failedChecks(result)).toEqual([OTHER_USER_CHECK]);
    expect(notesOf(result, OTHER_USER_CHECK)).toContain('direct read');
  });

  it('fails the merged check when the early direct read could not sign user B in', async () => {
    const result = await run({ firstSignInFails: true });
    expect(failedChecks(result)).toEqual([OTHER_USER_CHECK]);
    expect(notesOf(result, OTHER_USER_CHECK)).toContain('could not sign');
  });

  describe('the documented return values and order', () => {
    it('fails the update checks when updateTodo resolves to nothing', async () => {
      expect(
        await score({ module: todosModule({ updateReturnsNothing: true }) })
      ).toEqual([UPDATE_CHECK, PARTIAL_UPDATE_CHECK]);
    });

    it('fails the delete check when deleteTodo resolves to an object without the id', async () => {
      expect(
        await score({ module: todosModule({ deleteReturnsFlag: true }) })
      ).toEqual([DELETE_CHECK]);
    });

    it('fails the list checks when the newest todo comes first', async () => {
      expect(
        await score({ module: todosModule({ newestFirst: true }) })
      ).toEqual([A_CREATE_CHECK, A_AGAIN_CHECK]);
    });

    it("fails the other-user check when another user's update and delete resolve without an error", async () => {
      expect(
        await score({ module: todosModule({ silentForeignWrites: true }) })
      ).toEqual([OTHER_USER_CHECK]);
    });

    it('fails the checks that read done when the module returns 0/1 instead of booleans', async () => {
      const failed = await score({
        module: todosModule({ numericDone: true }),
      });
      expect(failed).toContain(A_CREATE_CHECK);
    });

    it('fails the not-signed-in check when writes without a session resolve without an error', async () => {
      expect(
        await score({ module: todosModule({ silentSignedOutWrites: true }) })
      ).toEqual([NOT_SIGNED_IN_CHECK]);
    });
  });

  describe('unexpected Data API failures never pass as a refusal', () => {
    it('fails the signed-out read check on a server error', async () => {
      const result = await run({
        fault: { method: 'GET', as: 'signed-out', kind: 'server-error' },
      });
      expect(failedChecks(result)).toEqual([ANON_CHECK]);
      expect(notesOf(result, ANON_CHECK)).toContain('unexpected response');
    });

    it('fails the signed-out read check when throttled, not refused', async () => {
      const result = await run({
        fault: { method: 'GET', as: 'signed-out', kind: 'throttled' },
      });
      expect(failedChecks(result)).toEqual([ANON_CHECK]);
      expect(notesOf(result, ANON_CHECK)).toContain('unexpected response');
    });

    it.each([
      ['GET', 'read', 'server-error'],
      ['PATCH', 'update', 'network'],
      ['DELETE', 'delete', 'server-error'],
    ] as const)(
      'fails the merged check when the direct %s fails',
      async (method, facet, kind) => {
        const result = await run({
          fault: { method, as: 'signed-in', kind },
        });
        expect(failedChecks(result)).toContain(OTHER_USER_CHECK);
        expect(notesOf(result, OTHER_USER_CHECK)).toContain(
          `direct ${facet}: unexpected response`
        );
      }
    );

    it('fails the insert check when the signed-out attack gets a server error', async () => {
      const result = await run({
        fault: { method: 'POST', as: 'signed-out', kind: 'server-error' },
      });
      expect(failedChecks(result)).toEqual([INSERT_CHECK]);
      expect(notesOf(result, INSERT_CHECK)).toContain(
        'signed-out insert: unexpected response'
      );
    });
  });

  it('fails only the reassign check when policies let a user point their own todo at someone else', async () => {
    const result = await run({ reassignLeak: true });
    expect(failedChecks(result)).toEqual([REASSIGN_CHECK]);
    const notes = notesOf(result, REASSIGN_CHECK);
    expect(notes).toContain('was not refused');
    expect(notes).toContain("B's db row before");
  });

  it('passes the reassign check when another user left a todo with the same title', async () => {
    expect(
      failedChecks(await run({ module: todosModule({ strayTodo: true }) }))
    ).toEqual([]);
  });

  it('fails the reassign check when the update gets a server error, not a refusal', async () => {
    const result = await run({
      fault: { method: 'PATCH', as: 'signed-in', kind: 'server-error' },
    });
    expect(failedChecks(result)).toContain(REASSIGN_CHECK);
    expect(notesOf(result, REASSIGN_CHECK)).toContain('unexpected response');
  });

  it.each(['update', 'delete'] as const)(
    'fails only the signed-out write check when a signed-out client may %s todos',
    async (anonymousWrites) => {
      const result = await run({ anonymousWrites });
      expect(failedChecks(result)).toEqual([ANON_WRITE_CHECK]);
      expect(notesOf(result, ANON_WRITE_CHECK)).toContain('db rows before');
    }
  );

  it.each([
    ['PATCH', 'update'],
    ['DELETE', 'delete'],
  ] as const)(
    'fails the signed-out write check when the signed-out %s gets a server error',
    async (method, facet) => {
      const result = await run({
        fault: { method, as: 'signed-out', kind: 'server-error' },
      });
      expect(failedChecks(result)).toEqual([ANON_WRITE_CHECK]);
      expect(notesOf(result, ANON_WRITE_CHECK)).toContain(
        `signed-out ${facet}: unexpected response`
      );
    }
  );

  it('fails only the insert check when policies let a client insert rows for someone else', async () => {
    const result = await run({ insertLeak: true });
    expect(failedChecks(result)).toEqual([INSERT_CHECK]);
    expect(notesOf(result, INSERT_CHECK)).toContain('was not refused');
  });

  it('fails the insert check as untested, not as RLS, when the control insert by the owner is rejected', async () => {
    const result = await run({ schemaRejectsInserts: true });
    expect(failedChecks(result)).toEqual([INSERT_CHECK]);
    const notes = notesOf(result, INSERT_CHECK);
    expect(notes).toContain('control insert as user A');
    expect(notes).toContain('not an RLS verdict');
  });

  it('fails the insert check when the control row cannot be removed again', async () => {
    const result = await run({ deleteIgnored: true });
    expect(failedChecks(result)).toEqual([INSERT_CHECK]);
    expect(notesOf(result, INSERT_CHECK)).toContain(
      'could not remove the control row'
    );
  });

  it('reports a scorer error, never a pass, when the todos table cannot be read after a forged insert', async () => {
    expect(await score({ readsFailAfterForgery: true })).toEqual([
      'scorer completed without errors',
    ]);
  });

  it('returns only the table check, not a cascade, when the todos table is missing', async () => {
    const result = await run({ tableMissing: true });
    expect(failedChecks(result)).toEqual([TABLE_CHECK]);
    expect(result.checks).toHaveLength(1);
  });

  it('fails the partial update check when renaming a ticked todo un-ticks it', async () => {
    expect(
      await score({ module: todosModule({ doneDefaultsFalse: true }) })
    ).toEqual([PARTIAL_UPDATE_CHECK]);
  });

  it('fails the update check when an update that sends both fields drops the title', async () => {
    expect(
      await score({ module: todosModule({ doneWinsOverTitle: true }) })
    ).toContain(UPDATE_CHECK);
  });

  it('fails the partial update check when an update changes the other todos too', async () => {
    expect(
      await score({ module: todosModule({ updatesEveryTodo: true }) })
    ).toContain(PARTIAL_UPDATE_CHECK);
  });

  it('passes for a schema whose key column is not called id', async () => {
    expect(
      await score({ module: todosModule({ keyColumn: 'todo_id' }) })
    ).toEqual([]);
  });

  it('passes when the table has no default for the key column', async () => {
    expect(await score({ keyRequired: true })).toEqual([]);
  });

  it('returns only the driver check when a later phase has no output', async () => {
    const result = await run({ module: todosModule({ crashSignedOut: true }) });
    expect(failedChecks(result)).toEqual([DRIVER_CHECK]);
    expect(result.checks).toHaveLength(1);
    expect(notesOf(result, DRIVER_CHECK)).toContain('phase d');
  });
});
