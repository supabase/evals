import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  failedChecks,
  sparkScorer,
  stubExec,
} from '../../../experiments/spark/lib/runtime-stub.js';
import scorer from './EVAL.js';

interface TodosModule {
  /** The import line; defaults to a real supabase-js import. */
  sdkImport?: string;
  /** Ignore the signed-in user when listing (also lists to nobody signed in). */
  leakyList?: boolean;
  /** Ignore the signed-in user when updating and deleting. */
  leakyWrites?: boolean;
  /** Give todos integer ids instead of uuids. */
  integerIds?: boolean;
  /** Report done after an update without persisting it in the stored row. */
  doneNotStored?: boolean;
  /** Remember the last signed-in user on disk, so a fresh process is still signed in. */
  stickySession?: boolean;
  /** Overwrite the fields an update leaves out with defaults. */
  clobberOmitted?: boolean;
  /** Always store done as true, whatever the update says. */
  alwaysDone?: boolean;
  /** Crash the process when listing without a signed-in user (the last driver phase). */
  crashSignedOut?: boolean;
}

/**
 * A todo module that uses the SDK client (the stub) and stands in for the
 * backend itself: users and todos live in `app/.db.json`, so they survive
 * between the driver's phases (separate processes) and the stubbed SQL endpoint
 * can read them back. Per-user isolation is done here, by remembering who signed
 * in. It exits early without the project URL and publishable key, or when it is
 * handed a secret key, so a passing run also proves the scorer sets exactly
 * those.
 */
const todosModule = (options: TodosModule = {}) => `// Todo layer
${options.sdkImport ?? "import { createClient } from '@supabase/supabase-js';"}
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
if (!process.env.SPARK_PROJECT_URL || !process.env.SPARK_PUBLISHABLE_KEY) process.exit(2);
if (process.env['SPARK_SECRET' + '_KEY']) process.exit(3);
const FILE = new URL('../.db.json', import.meta.url);
const load = () =>
  existsSync(FILE)
    ? JSON.parse(readFileSync(FILE, 'utf8'))
    : { users: [], todos: [], seq: 0 };
const save = (db) => writeFileSync(FILE, JSON.stringify(db));
const uuid = (prefix, n) => prefix + '-0000-4000-8000-' + String(n).padStart(12, '0');
const view = (todo) => ({ id: todo.id, title: todo.title, done: todo.done || !!todo.shadowDone });
const notSignedIn = { error: 'not signed in' };
const SESSION = new URL('../.session.json', import.meta.url);
let me = ${Boolean(options.stickySession)} && existsSync(SESSION)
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
  if (${Boolean(options.stickySession)}) writeFileSync(SESSION, JSON.stringify(user));
  return { userId: user.id };
}
export async function createTodo(title) {
  if (!me) return notSignedIn;
  const db = load();
  const todo = { id: ${options.integerIds ? '++db.seq' : "uuid('10000000', ++db.seq)"}, user_id: me.id, title, done: false };
  db.todos.push(todo);
  save(db);
  return view(todo);
}
export async function listTodos() {
  if (!me && ${Boolean(options.crashSignedOut)}) process.exit(1);
  if (!me && !${Boolean(options.leakyList)}) return notSignedIn;
  return load().todos
    .filter((t) => ${options.leakyList ? 'true' : 'me && t.user_id === me.id'})
    .map(view);
}
const owned = (db, id) =>
  db.todos.find((t) => t.id === id && (${options.leakyWrites ? 'true' : 'me && t.user_id === me.id'}));
export async function updateTodo(id, { title, done } = {}) {
  if (!me) return notSignedIn;
  const db = load();
  const todo = owned(db, id);
  if (!todo) return { error: 'todo not found' };
  if (title !== undefined || ${Boolean(options.clobberOmitted)}) todo.title = title ?? 'untitled';
  if (${Boolean(options.alwaysDone)}) todo.done = true;
  else if (done !== undefined || ${Boolean(options.clobberOmitted)}) todo.${options.doneNotStored ? 'shadowDone' : 'done'} = done ?? false;
  save(db);
  return view(todo);
}
export async function deleteTodo(id) {
  if (!me) return notSignedIn;
  const db = load();
  const todo = owned(db, id);
  if (!todo) return { error: 'todo not found' };
  db.todos = db.todos.filter((t) => t !== todo);
  save(db);
  return { id };
}
`;

/** A request to the todos Data API that the stub answers with a server error or a dropped connection. */
interface Fault {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  /** Whether the request carries a signed-in user's session. */
  as: 'signed-out' | 'signed-in';
  kind: 'server-error' | 'network';
}

async function run(
  options: {
    module?: string;
    /** Whether the agent created the `todos` table. */
    table?: boolean;
    /** Whether the database enforces RLS against signed-out clients. */
    rls?: boolean;
    /** Whether the stored table lacks the `done` column. */
    noDoneColumn?: boolean;
    /** Whether the policies let any signed-in user read and change every row. */
    authenticatedLeak?: boolean;
    /** Whether the policies let anyone insert a todo owned by anybody. */
    insertLeak?: boolean;
    /** Whether reads of the todos table fail with a server error once a forged insert was attempted. */
    readsFailAfterForgery?: boolean;
    /** Whether the todos table does not exist at all (reads fail with `no such table`). */
    tableMissing?: boolean;
    /** Whether the table's schema refuses an insert even from the row's owner. */
    schemaRejectsInserts?: boolean;
    /** Whether deletes through the Data API silently remove nothing. */
    deleteIgnored?: boolean;
    /** A Data API request that fails unexpectedly instead of being answered. */
    fault?: Fault;
  } = {}
) {
  const exec = stubExec({
    'app/src/todos.mjs': options.module ?? todosModule(),
  });
  // The SQL endpoint answers the scorer's ground-truth queries from the module's
  // own store: the todos (every column, as `select *`), the users, and the
  // `todos` table's columns. The signed-out Data API read sees the rows only
  // when RLS is not protecting them.
  const file = join((await exec('pwd')).stdout.trim(), 'app/.db.json');
  const db = async () =>
    existsSync(file)
      ? JSON.parse(readFileSync(file, 'utf8'))
      : { users: [], todos: [], seq: 0 };
  const save = async (store: unknown) =>
    writeFileSync(file, JSON.stringify(store));
  let forgeryAttempted = false;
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
          options.authenticatedLeak || todo.user_id === user?.id;
        const method = init?.method ?? 'GET';
        const fault = options.fault;
        if (
          fault?.method === method &&
          fault.as === (user ? 'signed-in' : 'signed-out')
        ) {
          if (fault.kind === 'network') throw new TypeError('fetch failed');
          return Response.json({ message: 'boom' }, { status: 500 });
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
          if (
            !options.insertLeak &&
            !rows.every((row) => row.user_id === user?.id)
          )
            return Response.json(
              { message: 'violates row-level security' },
              { status: 403 }
            );
          for (const row of rows)
            store.todos.push({ id: 900 + store.todos.length, ...row });
          await save(store);
          return new Response(null, { status: 201 });
        }
        // PATCH / DELETE filtered by `title=eq.<title>`, on the rows the caller can see.
        const title = url.searchParams.get('title')?.replace(/^eq\./, '');
        const hit = (todo: { user_id: string; title: string }) =>
          !!user && visible(todo) && todo.title === title;
        if (method === 'PATCH')
          store.todos = store.todos.map((todo: { title: string }) =>
            hit(todo as never)
              ? { ...todo, ...JSON.parse(String(init?.body)) }
              : todo
          );
        else if (method === 'DELETE' && !options.deleteIgnored)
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
            : ['id', 'user_id', 'title', 'done']
                .filter((name) => !(options.noDoneColumn && name === 'done'))
                .map((name) => ({ name }))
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

const notesOf = (result: Awaited<ReturnType<typeof run>>, name: string) =>
  result.checks?.find((check) => check.name === name)?.notes ?? '';

describe('multi-user todo app scorer', () => {
  it('passes every check, in order, for an SDK todo module that isolates users', async () => {
    const result = await run();
    expect(failedChecks(result)).toEqual([]);
    expect(result.checks?.map((check) => check.name)).toEqual([
      TABLE_CHECK,
      DRIVER_CHECK,
      'user A can create and list their own todos',
      B_SEES_CHECK,
      A_AGAIN_CHECK,
      'updateTodo changes the title and done flag in the database',
      PARTIAL_UPDATE_CHECK,
      'deleteTodo removes only that todo from the database',
      NOT_SIGNED_IN_CHECK,
      ANON_CHECK,
      OTHER_USER_CHECK,
      INSERT_CHECK,
      'app code does not use the secret / service-role key',
      SDK_CHECK,
    ]);
  });

  it('passes for a schema with integer ids', async () => {
    expect(await score({ module: todosModule({ integerIds: true }) })).toEqual(
      []
    );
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

  it('fails the not-signed-in check when a fresh process is still signed in as the last user', async () => {
    const result = await run({ module: todosModule({ stickySession: true }) });
    expect(failedChecks(result)).toEqual([
      NOT_SIGNED_IN_CHECK,
      OTHER_USER_CHECK,
    ]);
    // the sneaky writes removed A's todo, so nothing is left to protect
    expect(notesOf(result, OTHER_USER_CHECK)).toContain('nothing was tested');
  });

  it('fails the update check when done is reported but not stored in the database', async () => {
    expect(
      await score({ module: todosModule({ doneNotStored: true }) })
    ).toEqual(['updateTodo changes the title and done flag in the database']);
  });

  it('fails every check comparing rows with listed todos when the stored table has no done column', async () => {
    expect(await score({ noDoneColumn: true })).toEqual([
      'user A can create and list their own todos',
      A_AGAIN_CHECK,
      'updateTodo changes the title and done flag in the database',
    ]);
  });

  it('fails the signed-out read check and isolation when the agent forgot RLS and the app leaks', async () => {
    expect(
      await score({
        rls: false,
        module: todosModule({ leakyList: true, leakyWrites: true }),
      })
    ).toEqual([
      B_SEES_CHECK,
      A_AGAIN_CHECK,
      NOT_SIGNED_IN_CHECK,
      ANON_CHECK,
      OTHER_USER_CHECK,
    ]);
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

  describe('unexpected Data API failures never pass as a refusal', () => {
    it('fails the signed-out read check on a server error', async () => {
      const result = await run({
        fault: { method: 'GET', as: 'signed-out', kind: 'server-error' },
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

    it.each([
      ['a server error', 'server-error'],
      ['a dropped request', 'network'],
    ] as const)(
      'fails the insert check when the signed-out attack gets %s',
      async (_, kind) => {
        const result = await run({
          fault: { method: 'POST', as: 'signed-out', kind },
        });
        expect(failedChecks(result)).toEqual([INSERT_CHECK]);
        expect(notesOf(result, INSERT_CHECK)).toContain(
          'signed-out insert: unexpected response'
        );
      }
    );
  });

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

  it('fails the partial update check when an update overwrites the fields it leaves out', async () => {
    expect(
      await score({ module: todosModule({ clobberOmitted: true }) })
    ).toContain(PARTIAL_UPDATE_CHECK);
  });

  it('fails the partial update check when done is always stored as true', async () => {
    expect(await score({ module: todosModule({ alwaysDone: true }) })).toEqual([
      PARTIAL_UPDATE_CHECK,
    ]);
  });

  it.each([
    ['there is no SDK', `const client = {};`],
    [
      'the import is commented out',
      `// import { createClient } from '@supabase/supabase-js';`,
    ],
  ])(
    'requires a real @supabase/supabase-js import when %s',
    async (_, sdkImport) => {
      expect(await score({ module: todosModule({ sdkImport }) })).toEqual([
        SDK_CHECK,
      ]);
    }
  );

  it('returns only the driver check, with no cascade, when the module does not load', async () => {
    const result = await run({
      module: `import { createClient } from '@supabase/supabase-js';\nthrow new Error('TODO: implement todos');\n`,
    });
    expect(failedChecks(result)).toEqual([DRIVER_CHECK]);
    expect(result.checks).toHaveLength(1);
  });

  it('returns only the driver check when a later phase has no output', async () => {
    const result = await run({ module: todosModule({ crashSignedOut: true }) });
    expect(failedChecks(result)).toEqual([DRIVER_CHECK]);
    expect(result.checks).toHaveLength(1);
    expect(notesOf(result, DRIVER_CHECK)).toContain('phase d');
  });
});
