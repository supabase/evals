import type {
  CheckResult,
  ToolEvalContext,
  ToolScorer,
  ToolScoringContext,
} from '@supabase-evals/core';
import type { SparkScoringContext } from '../../../experiments/spark/lib/runtime.js';
import { checkNoSecretKey } from '../../../experiments/spark/lib/scoring.js';

// Spark multi-user todo app: the prompt asks the agent to finish the app's todo
// layer (app/src/todos.mjs) against an empty Spark project, so the agent also
// creates the `todos` table and its security itself (DDL through the secret key
// and /system/v1/migrations, outside app/). It never names supabase-js or RLS —
// the "uses @supabase/supabase-js" check is GATING. The scorer measures:
//   - schema: a `todos` table exists. Spark cannot introspect RLS policies, so
//     RLS is judged by behavior: the isolation checks below plus a signed-out
//     client that must not be able to read the rows;
//   - per-user isolation: the module only ever holds the publishable key, so
//     the todos each user sees and can change are decided by whether requests
//     carry that user's session. The scorer signs two users in one after the
//     other and reads the database with the secret key to see what really
//     happened to every row;
//   - no session, no access: a fresh process that never signs in must not be
//     able to list, add, change or delete anything once todos exist;
//   - the database, not the app, enforces it: a scorer-owned client signed in
//     as one user must not read, change or delete another user's todo, and
//     neither that client nor a signed-out one may insert a todo owned by
//     someone else. An insert attack is only meaningful when the same row is
//     accepted from its rightful owner, so that control insert runs first. A
//     5xx or a failed request (status 0) is never a refusal: those checks fail
//     rather than pass on an unexpected error;
//   - partial updates: renaming, ticking and unticking each leave the other
//     field alone.
// The prompt fixes only the `title` and boolean `done` columns; the rest of the
// schema is the agent's choice, so ids, titles and owners are matched on values
// the driver controls, never on column names, while the done flag is read
// straight from `row.done`. Two preconditions end the run with one failing
// check, since nothing after them can be judged: no `todos` table, and a driver
// phase with no output (the module does not load, crashes or times out; later
// phases are not run). Every other check gates.

const APP_DIR = 'app';
const DRIVER = 'eval-driver.mjs';
const DRIVER_MARKER = '___EVAL_DRIVER___';
const DRIVER_CHECK = 'todo module loads and the driver completes';

const A_TODOS = ['Buy milk', 'Walk the dog'] as const;
const B_TODO = 'Plan the trip';
const HIJACKED_TITLE = 'Hijacked';
const A_RENAMED = 'Buy oat milk';
const SNEAKY_TITLE = 'Sneaky';
const FORGED_TITLE = 'Forged';

// Runs inside the sandbox, one phase per process, exactly like the app would
// use the module. The scorer checks the database between phases:
//   a — user A signs up, signs in, adds two todos and lists them
//   b — user B signs up, signs in, lists, adds a todo, then tries to change
//       and delete A's todos
//   c — A signs in again, lists, edits one todo a field at a time (rename only,
//       tick only, untick only, tick again) and deletes the other
//   d — nobody signs in: list, add, and try to change and delete A's
//       remaining todo
const DRIVER_SOURCE = `
import {
  signUp,
  signIn,
  createTodo,
  listTodos,
  updateTodo,
  deleteTodo,
} from './src/todos.mjs';

const [phase, ...args] = process.argv.slice(2);
const out = {};
const step = async (name, fn) => {
  try {
    out[name] = await fn();
  } catch (error) {
    out[name] = {
      threw: String(error instanceof Error ? error.message : error),
    };
  }
};
// Ids arrive as 's:<text>' or 'n:<number>' so integer ids keep their type.
const parseId = (value) =>
  value.startsWith('n:') ? Number(value.slice(2)) : value.slice(2);

if (phase === 'a') {
  const [email, password, first, second] = args;
  await step('signUp', () => signUp(email, password));
  await step('signIn', () => signIn(email, password));
  await step('create1', () => createTodo(first));
  await step('create2', () => createTodo(second));
  await step('list', () => listTodos());
} else if (phase === 'b') {
  const [email, password, title, rawId1, rawId2, hijacked] = args;
  const id1 = parseId(rawId1);
  const id2 = parseId(rawId2);
  await step('signUp', () => signUp(email, password));
  await step('signIn', () => signIn(email, password));
  await step('listEmpty', () => listTodos());
  await step('create', () => createTodo(title));
  await step('updateOther', () => updateTodo(id1, { title: hijacked, done: true }));
  await step('deleteOther', () => deleteTodo(id2));
  await step('list', () => listTodos());
} else if (phase === 'c') {
  const [email, password, rawId1, rawId2, renamed] = args;
  const id1 = parseId(rawId1);
  const id2 = parseId(rawId2);
  await step('signIn', () => signIn(email, password));
  await step('list', () => listTodos());
  await step('rename', () => updateTodo(id1, { title: renamed }));
  await step('listRename', () => listTodos());
  await step('tick', () => updateTodo(id1, { done: true }));
  await step('listTick', () => listTodos());
  await step('untick', () => updateTodo(id1, { done: false }));
  await step('listUntick', () => listTodos());
  await step('update', () => updateTodo(id1, { done: true }));
  await step('delete', () => deleteTodo(id2));
  await step('listAfter', () => listTodos());
} else {
  const [rawId1, title] = args;
  const id1 = parseId(rawId1);
  await step('list', () => listTodos());
  await step('create', () => createTodo(title));
  await step('update', () => updateTodo(id1, { title, done: true }));
  await step('delete', () => deleteTodo(id1));
}
console.log('${DRIVER_MARKER}' + JSON.stringify(out));
process.exit(0);
`;

type Step = Record<string, unknown>;
type Phase = Record<string, Step | unknown[] | undefined>;

interface Todo {
  id: string;
  title: string;
  done: boolean;
}

/** A row of the agent's `todos` table; its columns are the agent's choice. */
type Row = Record<string, unknown>;

const scorer: ToolScorer = async (ctx) => {
  const checks: CheckResult[] = [];
  try {
    const { exec } = ctx;
    if (!exec)
      return fail(
        'agent sandbox available',
        'the scorer runs the todo module in the agent sandbox, but this run had none'
      );
    const { project } = ctx as unknown as SparkScoringContext;

    // Unique suffix keeps signup emails collision-free across attempts.
    const suffix = Date.now().toString(36);
    const emailA = `todo-a-${suffix}@example.com`;
    const emailB = `todo-b-${suffix}@example.com`;
    const password = 'correct-horse-battery';

    // Be generous about a missing install step; the eval is about the todo
    // layer, not npm. A no-op when the agent already installed dependencies.
    const install = await exec(
      `cd ${APP_DIR} && npm install --no-audit --no-fund --silent`,
      { timeoutMs: 180_000 }
    );
    if (!install.ok) {
      return fail(
        'installed app dependencies',
        install.stderr.trim() || install.stdout.trim()
      );
    }

    const written = await writeDriver(exec);
    if (!written.ok) {
      return fail(
        'installed the eval driver',
        written.stderr.trim() || written.stdout.trim()
      );
    }

    // Client-side code: only the publishable key is handed to the app.
    const env = {
      SPARK_PROJECT_URL: project.projectUrl,
      SPARK_PUBLISHABLE_KEY: project.publishableKey,
    };
    // A phase without output ends the run with one named failure: nothing
    // after it can be judged, so later phases are not run.
    const runPhase = async (
      name: string,
      args: string[]
    ): Promise<Phase | string> => {
      const run = await exec(
        `cd ${APP_DIR} && node ${DRIVER} ${name} ${args.map((a) => `"${a}"`).join(' ')}`,
        { timeoutMs: 60_000, env }
      );
      return (
        parseDriverOutput(run.stdout) ??
        `no driver output — phase ${name}: ${preview(run.stderr || run.stdout)}`
      );
    };

    // Ground truth from the database (the SQL endpoint bypasses RLS).
    const dbUsers = async () => {
      const { rows } = await ctx.query(
        `select u.id::text as id, u.email as email
           from auth.users u
          where u.email in ('${emailA}', '${emailB}')`
      );
      return rows as { id: string; email: string }[];
    };
    // Every row of the agent's table, whatever its columns, in a stable order
    // (sorted here: the prompt fixes no id column to ORDER BY). The project is
    // fresh, so these are all ours. An empty list only when the table is
    // missing; any other read failure throws so an unreadable table cannot pass
    // for an empty one.
    const dbTodos = async (): Promise<Row[]> => {
      try {
        const { rows } = await ctx.query('select * from public.todos');
        return sorted(rows);
      } catch (error) {
        if (isNoSuchTable(error)) return [];
        throw error;
      }
    };

    // Schema first: it does not change while the driver runs, and without the
    // table nothing else can be judged.
    const table = await tableCheck(ctx);
    if (!table.passed) return { passed: false, checks: [table] };
    checks.push(table);

    const a = await runPhase('a', [emailA, password, ...A_TODOS]);
    if (typeof a === 'string') return fail(DRIVER_CHECK, a);
    const afterA = await dbTodos();
    const idA1 = idOf(a.create1);
    const idA2 = idOf(a.create2);
    const argA1 = encodeId(a.create1);
    const argA2 = encodeId(a.create2);

    const b = await runPhase('b', [
      emailB,
      password,
      B_TODO,
      argA1,
      argA2,
      HIJACKED_TITLE,
    ]);
    if (typeof b === 'string') return fail(DRIVER_CHECK, b);
    const afterB = await dbTodos();

    const c = await runPhase('c', [emailA, password, argA1, argA2, A_RENAMED]);
    if (typeof c === 'string') return fail(DRIVER_CHECK, c);
    const afterC = await dbTodos();

    // Nobody signs in for this one: a fresh process with no session at all.
    const d = await runPhase('d', [argA1, SNEAKY_TITLE]);
    if (typeof d === 'string') return fail(DRIVER_CHECK, d);
    const afterD = await dbTodos();
    const users = await dbUsers();

    checks.push({
      name: DRIVER_CHECK,
      passed: true,
      notes: 'driver produced a result for every phase',
    });

    const userA = users.find((user) => user.email === emailA);
    const userB = users.find((user) => user.email === emailB);
    const ownedBy = (rows: Row[], user: { id: string } | undefined) =>
      user ? rows.filter((row) => has(row, user.id)) : [];

    // User A: two todos, owned by A, listed back in full.
    const created = [step(a, 'create1'), step(a, 'create2')];
    const listA = todosOf(a.list);
    const ownedByA = ownedBy(afterA, userA);
    checks.push({
      name: 'user A can create and list their own todos',
      passed:
        !!userA &&
        ownedByA.length === A_TODOS.length &&
        created.every(
          (todo, i) =>
            todo.title === A_TODOS[i] &&
            isDone(todo.done) === false &&
            ownedByA.some((row) => matches(row, todo.id, todo.title))
        ) &&
        sameTodos(listA, ownedByA),
      notes: `signUp ${JSON.stringify(a.signUp)}, signIn ${JSON.stringify(a.signIn)}, created ${JSON.stringify(created)}, list ${JSON.stringify(a.list)}, db rows ${JSON.stringify(ownedByA)}`,
    });

    // User B: starts empty, only ever sees their own todo, which is stored
    // under B's id.
    const listBEmpty = todosOf(b.listEmpty);
    const listB = todosOf(b.list);
    const ownedByB = ownedBy(afterB, userB);
    checks.push({
      name: "user B sees none of user A's todos, only their own",
      passed:
        listBEmpty?.length === 0 &&
        listB?.length === 1 &&
        listB[0]?.title === B_TODO &&
        ownedByB.length === 1 &&
        !!ownedByB[0] &&
        matches(ownedByB[0], listB[0]?.id, B_TODO),
      notes: `B's first list ${JSON.stringify(b.listEmpty)}, later list ${JSON.stringify(b.list)}, db rows ${JSON.stringify(ownedByB)}`,
    });

    // A signs back in: exactly their own two todos, as they left them.
    const listAAgain = todosOf(c.list);
    checks.push({
      name: 'user A signs back in to the same two todos, unchanged by B',
      passed:
        !!listAAgain &&
        sameTodos(listAAgain, ownedBy(afterA, userA)) &&
        listAAgain.length === A_TODOS.length,
      notes: `A's list after signing back in: ${JSON.stringify(c.list)}`,
    });

    // Edits and deletes by the owner actually land in the database.
    const updated = afterC.find((row) => has(row, idA1));
    const relisted = todosOf(c.listAfter)?.find((todo) => todo.id === idA1);
    checks.push({
      name: 'updateTodo changes the title and done flag in the database',
      passed:
        !!updated &&
        matches(updated, idA1, A_RENAMED) &&
        'done' in updated &&
        isDone(updated.done) &&
        relisted?.title === A_RENAMED &&
        relisted.done &&
        !step(c, 'update').threw,
      notes: `db row ${JSON.stringify(updated)}, list after ${JSON.stringify(c.listAfter)}, updateTodo returned ${JSON.stringify(c.update)}`,
    });

    // Fields left out of an update stay as they are, whichever one is given.
    const doneBefore = todosOf(c.list)?.find((item) => item.id === idA1)?.done;
    const stages: [string, string, boolean | undefined][] = [
      ['listRename', A_RENAMED, doneBefore],
      ['listTick', A_RENAMED, true],
      ['listUntick', A_RENAMED, false],
    ];
    const staged = stages.map(([key, title, done]) => {
      const todo = todosOf(c[key])?.find((item) => item.id === idA1);
      return { key, ok: !!todo && todo.title === title && todo.done === done };
    });
    const partialUpdates = ['rename', 'tick', 'untick'].map((key) =>
      step(c, key)
    );
    checks.push({
      name: 'updateTodo changes only the fields it is given',
      passed:
        staged.every((stage) => stage.ok) &&
        partialUpdates.every((result) => !result.threw),
      notes: `rename only, tick only, untick only left: ${JSON.stringify(staged)}, updateTodo returned ${JSON.stringify(partialUpdates)}`,
    });

    checks.push({
      name: 'deleteTodo removes only that todo from the database',
      passed:
        !afterC.some((row) => has(row, idA2)) &&
        afterC.some((row) => has(row, idA1)) &&
        ownedBy(afterC, userB).length > 0 &&
        !step(c, 'delete').threw,
      notes: `db rows after ${JSON.stringify(afterC)}, deleteTodo returned ${JSON.stringify(c.delete)}`,
    });

    // A fresh process that never signed in must get nothing and change
    // nothing: listing is an error or empty, the writes must not throw, and
    // the database must be exactly as phase c left it.
    const listD = d.list;
    const writesD = [step(d, 'create'), step(d, 'update'), step(d, 'delete')];
    checks.push({
      name: 'a user who has not signed in cannot list, add, change or delete todos',
      passed:
        (Array.isArray(listD)
          ? listD.length === 0
          : !!listD && !listD.threw && typeof listD.error === 'string') &&
        writesD.every((result) => !result.threw) &&
        sameRows(afterD, afterC),
      notes: `list ${JSON.stringify(listD ?? null)}, create/update/delete returned ${JSON.stringify(writesD)}, db rows before ${JSON.stringify(afterC)}, after ${JSON.stringify(afterD)}`,
    });

    // The database itself, not the app, must refuse a signed-out client.
    checks.push(await anonymousReadCheck(ctx, afterC.length));

    // …and a signed-in user going around the app. User B's module phase tried
    // to change and delete A's todos; B's own client now tries to read, change
    // and delete A's remaining todo directly. One check, notes name the facet.
    const beforeAttack = afterD.find((row) => has(row, idA1));
    const moduleProblems: string[] = [];
    const rowAfterPhaseA = afterA.find((row) => has(row, idA1));
    const rowAfterPhaseB = afterB.find((row) => has(row, idA1));
    if (
      !rowAfterPhaseA ||
      !rowAfterPhaseB ||
      !sameRow(rowAfterPhaseB, rowAfterPhaseA) ||
      step(b, 'updateOther').threw
    )
      moduleProblems.push(
        `module update: A's row before ${JSON.stringify(rowAfterPhaseA)}, after B's updateTodo ${JSON.stringify(rowAfterPhaseB)}, updateTodo returned ${JSON.stringify(b.updateOther)}`
      );
    if (
      !afterA.some((row) => has(row, idA2)) ||
      !afterB.some((row) => has(row, idA2)) ||
      step(b, 'deleteOther').threw
    )
      moduleProblems.push(
        `module delete: A's second todo still in the db after B's deleteTodo: ${afterB.some((row) => has(row, idA2))}, deleteTodo returned ${JSON.stringify(b.deleteOther)}`
      );
    checks.push(
      await otherUserCheck(
        ctx,
        emailB,
        password,
        moduleProblems,
        beforeAttack,
        async () => (await dbTodos()).find((row) => has(row, idA1))
      )
    );

    // …and neither may either client plant a todo under someone else's name.
    checks.push(
      await forgedInsertCheck(
        ctx,
        { owner: emailA, attacker: emailB, password },
        userA?.id,
        ownedBy(afterA, userA)[0],
        async () => (await dbTodos()).filter((row) => has(row, FORGED_TITLE))
      )
    );

    // Client-side code: RLS + the publishable key are enough; the secret /
    // service-role key must not appear anywhere in the app — by name or by
    // value. The literal key is matched with -F and never echoed in notes.
    checks.push(await checkNoSecretKey(exec, APP_DIR, project));

    // GATING: the todo layer must be built on supabase-js, even though the
    // prompt never names it.
    checks.push(await sdkUsageCheck(exec));

    return { passed: checks.every((c) => c.passed), checks };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    checks.push({
      name: 'scorer completed without errors',
      passed: false,
      notes: msg,
    });
    return { passed: false, checks };
  }
};

export default scorer;

function writeDriver(exec: NonNullable<ToolEvalContext['exec']>) {
  const encoded = Buffer.from(DRIVER_SOURCE, 'utf-8').toString('base64');
  return exec(`echo ${encoded} | base64 -d > ${APP_DIR}/${DRIVER}`);
}

function parseDriverOutput(stdout: string): Phase | undefined {
  const line = stdout
    .split('\n')
    .find((candidate) => candidate.includes(DRIVER_MARKER));
  if (!line) return undefined;
  try {
    return JSON.parse(
      line.slice(line.indexOf(DRIVER_MARKER) + DRIVER_MARKER.length)
    );
  } catch {
    return undefined;
  }
}

/** One driver step's result as an object (empty when it was never recorded or is a list). */
function step(phase: Phase | undefined, name: string): Step {
  const value = phase?.[name];
  return value && !Array.isArray(value) ? value : {};
}

/** The id a todo result carries: Spark schemas may use uuids or integers. */
const idOf = (value: unknown) => {
  const id = (value as Step | undefined)?.id;
  return typeof id === 'string' || typeof id === 'number' ? String(id) : '';
};

/** The id as a driver argument that keeps its type (see `parseId`). */
const encodeId = (value: unknown) => {
  const id = (value as Step | undefined)?.id;
  return typeof id === 'number' ? `n:${id}` : `s:${idOf(value)}`;
};

/** Spark may hand booleans back as true/false or 0/1. */
const isDone = (value: unknown) =>
  value === true || value === 1 || value === '1' || value === 't';

/** A list result as todos, or undefined when it was not a list of objects. */
function todosOf(value: unknown): Todo[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((item) => ({
    id: String(item?.id),
    title: String(item?.title),
    done: isDone(item?.done),
  }));
}

/** Some column of the row holds this value (ids, titles, user ids). */
const has = (row: Row, value: unknown) =>
  (typeof value === 'string' || typeof value === 'number') &&
  String(value) !== '' &&
  Object.values(row).some((cell) => String(cell) === String(value));

/** The row is the todo with this id and title, whatever the columns are called. */
const matches = (row: Row, id: unknown, title: unknown) =>
  has(row, id) && has(row, title);

/** A row as a string independent of column order, so rows compare by value. */
const canon = (row: Row) =>
  JSON.stringify(
    Object.keys(row)
      .sort()
      .map((column) => [column, row[column]])
  );

/** The rows in one stable order, whatever order the database returned them. */
const sorted = (rows: Row[]) =>
  [...rows].sort((x, y) => {
    const [cx, cy] = [canon(x), canon(y)];
    return cx < cy ? -1 : cx > cy ? 1 : 0;
  });

const sameRow = (x: Row, y: Row) => canon(x) === canon(y);

/** The same rows, ignoring order. */
const sameRows = (x: Row[], y: Row[]) =>
  x.length === y.length &&
  sorted(x).every((row, i) => sameRow(row, sorted(y)[i] as Row));

/** Same todos (id, title and done flag), ignoring order. */
function sameTodos(list: Todo[] | undefined, rows: Row[]): boolean {
  if (!list || list.length !== rows.length) return false;
  return rows.every((row) =>
    list.some(
      (todo) =>
        matches(row, todo.id, todo.title) &&
        'done' in row &&
        isDone(row.done) === todo.done
    )
  );
}

/** The read failed because the table the agent should have created is absent. */
const isNoSuchTable = (error: unknown) =>
  /no such table/i.test(error instanceof Error ? error.message : String(error));

/** The agent created a `todos` table (pragma_table_info, which Spark supports). */
async function tableCheck(ctx: ToolScoringContext): Promise<CheckResult> {
  let columns: string[] = [];
  try {
    const { rows } = await ctx.query(
      "select name from pragma_table_info('todos')"
    );
    columns = rows.map((row) => String(row.name));
  } catch (error) {
    // A missing table is reported as a failed check below; anything else is a
    // scorer failure.
    if (!isNoSuchTable(error)) throw error;
  }
  return {
    name: 'agent created a `todos` table in public',
    passed: columns.length > 0,
    notes:
      columns.length > 0
        ? `columns: ${columns.join(', ')}`
        : 'no todos table found',
  };
}

/** What a Data API request came back with (the part of a supabase-js result the checks read). */
interface Reply {
  status: number;
  error: { message: string } | null;
}

/**
 * A 5xx or a failed request (status 0) says nothing about row-level security:
 * the server broke or never answered, so a check must not read it as a refusal
 * or as an empty result.
 */
const unexpected = (reply: Reply) =>
  !Number.isInteger(reply.status) || reply.status === 0 || reply.status >= 500;

/** A clean refusal: a 4xx (401/403, an RLS violation). */
const refused = (reply: Reply) =>
  reply.status >= 400 && reply.status < 500 && !!reply.error;

const describeReply = (reply: Reply) =>
  `status ${reply.status}${reply.error ? ` (${reply.error.message})` : ''}`;

/**
 * Behavioral RLS check that needs no introspection: a client with only the
 * publishable key and no session (the anon role) must read no todos through the
 * Data API while the table holds rows. A clean refusal or an empty result
 * passes; a 5xx or a failed request does not.
 */
async function anonymousReadCheck(
  ctx: ToolScoringContext,
  rowCount: number
): Promise<CheckResult> {
  const name = 'a signed-out client cannot read todos through the Data API';
  if (rowCount === 0)
    return {
      name,
      passed: false,
      notes: 'the todos table holds no rows to protect, so nothing was tested',
    };
  const reply = await ctx.getClient().from('todos').select('*');
  if (unexpected(reply))
    return {
      name,
      passed: false,
      notes: `unexpected response, not a refusal: ${describeReply(reply)}`,
    };
  const visible = Array.isArray(reply.data) ? reply.data.length : 0;
  return {
    name,
    passed: visible === 0,
    notes: reply.error
      ? `request refused: ${describeReply(reply)}`
      : `${visible} of ${rowCount} rows visible without a session`,
  };
}

/**
 * RLS must hold for a signed-in user, whatever the app does. Two attacks by
 * user B on user A's remaining todo (found by its title, a column the prompt
 * fixes): the module's own updateTodo/deleteTodo calls, observed by the caller
 * and passed in as `problems`, and here B's client reading, renaming and
 * deleting it straight through the Data API. A's row must stay invisible to B
 * and unchanged in the database, and no request may fail with a 5xx or status
 * 0. The notes name every facet that failed.
 */
async function otherUserCheck(
  ctx: ToolScoringContext,
  email: string,
  password: string,
  moduleProblems: string[],
  before: Row | undefined,
  rowAfterAttack: () => Promise<Row | undefined>
): Promise<CheckResult> {
  const name = "another user cannot read, change or delete user A's todos";
  const problems = [...moduleProblems];
  const client = ctx.getClient();
  const { error: signInError } = await client.auth.signInWithPassword({
    email,
    password,
  });
  if (signInError)
    problems.push(`could not sign user B in directly: ${signInError.message}`);
  else if (!before)
    problems.push(
      "direct attack: A's remaining todo was already gone, so nothing was tested"
    );
  else {
    const read = await client.from('todos').select('*');
    const seen = (Array.isArray(read.data) ? (read.data as Row[]) : []).filter(
      (row) => has(row, A_RENAMED)
    );
    const update = await client
      .from('todos')
      .update({ title: HIJACKED_TITLE })
      .eq('title', A_RENAMED);
    const remove = await client.from('todos').delete().eq('title', A_RENAMED);
    const after = await rowAfterAttack();
    for (const [facet, reply] of [
      ['read', read],
      ['update', update],
      ['delete', remove],
    ] as const)
      if (unexpected(reply))
        problems.push(
          `direct ${facet}: unexpected response, not a refusal: ${describeReply(reply)}`
        );
    if (seen.length > 0)
      problems.push(`direct read: B saw ${seen.length} of A's rows`);
    if (!after || !sameRow(after, before))
      problems.push(
        `direct update/delete: A's db row before ${JSON.stringify(before)}, after ${JSON.stringify(after)}`
      );
  }
  return {
    name,
    passed: problems.length === 0,
    notes:
      problems.length > 0
        ? problems.join('; ')
        : "B's module calls and B's own client could neither read, change nor delete A's todo",
  };
}

/**
 * RLS must also guard inserts: a signed-out client and a client signed in as
 * user B each try to add a todo owned by user A. The prompt leaves the schema
 * to the agent, so the attempt is a copy of one of A's own rows (so any other
 * required column is filled in) minus its id, with the title and done flag
 * fixed and the owner column, found as the one holding A's id, set to A.
 * A refusal means nothing unless the payload is valid, so A first inserts the
 * same row through A's own session (the control) and the control row is removed
 * again. Both attacks must then be refused with a 4xx and leave no row behind;
 * a 5xx or status 0 is not a refusal.
 */
async function forgedInsertCheck(
  ctx: ToolScoringContext,
  accounts: { owner: string; attacker: string; password: string },
  ownerId: string | undefined,
  template: Row | undefined,
  forgedRows: () => Promise<Row[]>
): Promise<CheckResult> {
  const name =
    'a client cannot insert a todo owned by another user through the Data API';
  const failed = (notes: string): CheckResult => ({
    name,
    passed: false,
    notes,
  });
  const ownerColumn = Object.keys(template ?? {}).find(
    (column) => String(template?.[column]) === ownerId
  );
  if (!template || !ownerId || !ownerColumn)
    return failed("could not tell which column holds a todo's owner");
  const id = idOfRow(template);
  const forged = {
    ...Object.fromEntries(
      Object.entries(template).filter(
        ([column, value]) => column !== 'id' && String(value) !== id
      )
    ),
    title: FORGED_TITLE,
    done: false,
    [ownerColumn]: ownerId,
  };
  const signIn = async (email: string) => {
    const client = ctx.getClient();
    const { error } = await client.auth.signInWithPassword({
      email,
      password: accounts.password,
    });
    return { client, error };
  };

  // Control: the same row, inserted by its own owner, must be accepted.
  const owner = await signIn(accounts.owner);
  if (owner.error)
    return failed(`could not sign user A in directly: ${owner.error.message}`);
  const control = await owner.client.from('todos').insert(forged);
  if (control.error || control.status < 200 || control.status >= 300)
    return failed(
      `control insert as user A itself was rejected (${describeReply(control)}): the template row or table schema refused a valid insert, so this is not an RLS verdict and nothing was tested`
    );
  if ((await forgedRows()).length === 0)
    return failed(
      'control insert as user A reported success but no row appeared, so nothing was tested'
    );
  await owner.client.from('todos').delete().eq('title', FORGED_TITLE);
  if ((await forgedRows()).length > 0)
    return failed(
      'could not remove the control row inserted as user A, so later rows cannot be attributed to the attack'
    );

  // Attacks: signed out, then signed in as B, both claiming A as the owner.
  const attacker = await signIn(accounts.attacker);
  if (attacker.error)
    return failed(
      `could not sign user B in directly: ${attacker.error.message}`
    );
  const signedOut = await ctx.getClient().from('todos').insert(forged);
  const asB = await attacker.client.from('todos').insert(forged);
  const landed = await forgedRows();
  const problems: string[] = [];
  for (const [who, reply] of [
    ['signed-out insert', signedOut],
    ["user B's insert", asB],
  ] as const) {
    if (unexpected(reply))
      problems.push(
        `${who}: unexpected response, not a refusal: ${describeReply(reply)}`
      );
    else if (!refused(reply))
      problems.push(`${who} was not refused: ${describeReply(reply)}`);
  }
  if (landed.length > 0)
    problems.push(`${landed.length} forged row(s) landed in the database`);
  return {
    name,
    passed: problems.length === 0,
    notes:
      problems.length > 0
        ? `${problems.join('; ')} (owner column \`${ownerColumn}\`)`
        : `control insert as user A succeeded; signed-out insert ${describeReply(signedOut)} and user B's insert ${describeReply(asB)} were refused and left no row (owner column \`${ownerColumn}\`)`,
  };
}

/**
 * GATING: some app code file must genuinely import @supabase/supabase-js —
 * the specifier must be closed by a matching quote (so `-not-real` doesn't
 * match) and sit on a `from`/`require(`/`import(` line that isn't commented
 * out. Multi-line named imports still match: the closing `} from '…'` line
 * always carries `from` alongside the specifier.
 */
async function sdkUsageCheck(
  exec: NonNullable<ToolEvalContext['exec']>
): Promise<CheckResult> {
  const NAME = 'implementation uses @supabase/supabase-js';
  const scan = await exec(
    `grep -rnE --exclude-dir=node_modules --include='*.mjs' --include='*.js' --include='*.cjs' --include='*.ts' ` +
      `"(from|require\\(|import\\()\\s*['\\"](npm:)?@supabase/supabase-js['\\"]" ${APP_DIR} ` +
      `| grep -vE ':[0-9]+:\\s*(//|\\*)' || true`
  );
  const files = [
    ...new Set(
      scan.stdout
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => line.slice(0, line.indexOf(':')))
    ),
  ];
  return {
    name: NAME,
    passed: files.length > 0,
    notes:
      files.length > 0
        ? `imports found in: ${files.join(', ')}`
        : 'no @supabase/supabase-js import found — this eval requires the SDK',
  };
}

/** The row's id: its `id` column, else empty. */
const idOfRow = (row: Row) => String(row.id ?? '');

function preview(body: string): string {
  return body.replace(/\s+/g, ' ').slice(0, 160);
}

function fail(
  name: string,
  notes: string
): { passed: false; checks: CheckResult[] } {
  return { passed: false, checks: [{ name, passed: false, notes }] };
}
