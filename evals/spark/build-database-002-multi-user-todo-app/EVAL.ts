import { randomUUID } from 'node:crypto';
import type {
  CheckResult,
  ToolEvalContext,
  ToolScorer,
  ToolScoringContext,
} from '@supabase-evals/core';
import type { SparkScoringContext } from '../../../experiments/spark/lib/runtime.js';
import {
  checkNoCredentialLeak,
  checkNoSecretKey,
  checkUsesSdk,
} from '../../../experiments/spark/lib/scoring.js';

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
//     able to list, add, change or delete anything once todos exist. It runs
//     from a copy of the app's source only, with an empty home and temp
//     directory, so no persisted session can be reloaded (see isolate);
//   - the database, not the app, enforces it: a scorer-owned client signed in
//     as one user must not read, change or delete another user's todo, nor hand
//     its own todo over to someone else, and neither that client nor a signed-out
//     one may insert a todo owned by someone else; a signed-out client must not
//     change or delete any todo either. An insert attack is only meaningful when
//     the same row is accepted from its rightful owner, so that control insert
//     runs first. A 5xx or a failed request (status 0) is never a refusal: those
//     checks fail rather than pass on an unexpected error;
//   - the documented contract: updateTodo resolves to the updated todo,
//     deleteTodo to `{ id }`, signed-out writes to `{ error }`, and listTodos
//     returns the todos oldest first;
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

// Not in alphabetical order: a list sorted by title must not pass for oldest first.
const A_TODOS = ['Walk the dog', 'Buy milk'] as const;
const B_TODO = 'Plan the trip';
const HIJACKED_TITLE = 'Hijacked';
const A_TEMP = 'Buy almond milk';
const A_RENAMED = 'Buy oat milk';
const A_FINAL = 'Buy soy milk';
const SNEAKY_TITLE = 'Sneaky';
const FORGED_TITLE = 'Forged';

// Runs inside the sandbox, one phase per process, exactly like the app would
// use the module. The scorer checks the database between phases:
//   a — user A signs up, signs in, adds two todos and lists them
//   b — user B signs up, signs in, lists, adds a todo, then tries to change
//       and delete A's todos
//   c — A signs in again, lists, edits one todo a field at a time (rename
//       only, tick only, rename a ticked todo, untick only), then renames and
//       ticks it in one update, and deletes the other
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
  const [email, password, rawId1, rawId2, temp, renamed, final] = args;
  const id1 = parseId(rawId1);
  const id2 = parseId(rawId2);
  await step('signIn', () => signIn(email, password));
  await step('list', () => listTodos());
  await step('rename', () => updateTodo(id1, { title: temp }));
  await step('listRename', () => listTodos());
  await step('tick', () => updateTodo(id1, { done: true }));
  await step('listTick', () => listTodos());
  await step('renameDone', () => updateTodo(id1, { title: renamed }));
  await step('listRenameDone', () => listTodos());
  await step('untick', () => updateTodo(id1, { done: false }));
  await step('listUntick', () => listTodos());
  await step('update', () => updateTodo(id1, { title: final, done: true }));
  await step('listUpdate', () => listTodos());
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
  let isolation: Isolation | undefined;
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

    // The signed-out phase must not find a session, wherever the module keeps
    // one: it runs from a state-free copy of the app's source (see isolate).
    const isolated = await isolate(exec);
    if (typeof isolated === 'string')
      return fail('prepared an isolated copy of the app', isolated);
    isolation = isolated;

    // Client-side code: only the publishable key is handed to the app. The
    // sandbox env also holds the secret key (the agent needs it for
    // migrations), so each phase unsets it.
    const env = {
      SPARK_PROJECT_URL: project.projectUrl,
      SPARK_PUBLISHABLE_KEY: project.publishableKey,
    };
    // A phase without output ends the run with one named failure: nothing
    // after it can be judged, so later phases are not run.
    const runPhase = async (
      name: string,
      args: string[],
      sandbox?: Isolation
    ): Promise<Phase | string> => {
      const run = await exec(
        `cd "${sandbox?.appDir ?? APP_DIR}" && env -u SPARK_SECRET_KEY ${sandbox?.env ?? ''} node ${DRIVER} ${name} ${args.map((a) => `"${a}"`).join(' ')}`,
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
    // Every row of the agent's table, sorted (the prompt fixes no id column to
    // ORDER BY). The table check has already gated on the table existing.
    const dbTodos = async (): Promise<Row[]> =>
      sorted((await ctx.query('select * from public.todos')).rows);

    // Schema first: it does not change while the driver runs, and without the
    // table nothing else can be judged.
    const { check: table, primaryKeys } = await tableCheck(ctx);
    if (!table.passed) return { passed: false, checks: [table] };
    checks.push(table);

    const a = await runPhase('a', [emailA, password, ...A_TODOS]);
    if (typeof a === 'string') return fail(DRIVER_CHECK, a);
    const afterA = await dbTodos();
    const idA1 = idOf(a.create1);
    const idA2 = idOf(a.create2);
    const argA1 = encodeId(a.create1);
    const argA2 = encodeId(a.create2);
    // The agent names its own id column. Find it once, from the two rows A just
    // created, so a numeric id cannot match another integer column's value.
    const idColumn = idColumnOf(afterA, [
      [idA1, A_TODOS[0]],
      [idA2, A_TODOS[1]],
    ]);
    const hasId = (row: Row, id: unknown) =>
      idColumn ? String(row[idColumn]) === String(id) : has(row, id);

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
    // A's todos are both unfinished now; after phase c one is done and one gone.
    const unfinishedRead = await unfinishedReadProblem(ctx, emailB, password);

    const c = await runPhase('c', [
      emailA,
      password,
      argA1,
      argA2,
      A_TEMP,
      A_RENAMED,
      A_FINAL,
    ]);
    if (typeof c === 'string') return fail(DRIVER_CHECK, c);
    const afterC = await dbTodos();

    // Nobody signs in for this one: a fresh process with no session at all.
    const d = await runPhase('d', [argA1, SNEAKY_TITLE], isolated);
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

    // User A: two todos, owned by A, listed back in full, oldest first.
    const created = [step(a, 'create1'), step(a, 'create2')];
    const listA = todosOf(a.list);
    const ownedByA = ownedBy(afterA, userA);
    checks.push({
      name: 'user A can create and list their own todos',
      passed:
        authed(a.signUp, userA) &&
        authed(a.signIn, userA) &&
        ownedByA.length === A_TODOS.length &&
        created.every(
          (todo, i) =>
            todo.title === A_TODOS[i] &&
            hasDone(todo) &&
            todo.done === false &&
            ownedByA.some((row) => matches(row, todo.id, todo.title))
        ) &&
        sameTodos(listA, ownedByA) &&
        inOrder(listA, [idA1, idA2]),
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
        authed(b.signUp, userB) &&
        authed(b.signIn, userB) &&
        listBEmpty?.length === 0 &&
        listB?.length === 1 &&
        listB[0]?.title === B_TODO &&
        ownedByB.length === 1 &&
        !!ownedByB[0] &&
        matches(ownedByB[0], listB[0]?.id, B_TODO),
      notes: `B's first list ${JSON.stringify(b.listEmpty)}, later list ${JSON.stringify(b.list)}, db rows ${JSON.stringify(ownedByB)}`,
    });

    // A signs back in: exactly their own two todos, as they left them, oldest first.
    const listAAgain = todosOf(c.list);
    checks.push({
      name: 'user A signs back in to the same two todos, unchanged by B',
      passed:
        authed(c.signIn, userA) &&
        !!listAAgain &&
        sameTodos(listAAgain, ownedBy(afterA, userA)) &&
        inOrder(listAAgain, [idA1, idA2]),
      notes: `A's list after signing back in: ${JSON.stringify(c.list)}`,
    });

    // Edits and deletes by the owner actually land in the database.
    const updated = afterC.find((row) => hasId(row, idA1));
    const relisted = todosOf(c.listAfter)?.find((todo) => todo.id === idA1);
    checks.push({
      name: 'updateTodo changes the title and done flag in the database',
      passed:
        !!updated &&
        matches(updated, idA1, A_FINAL) &&
        'done' in updated &&
        isDone(updated.done) &&
        relisted?.title === A_FINAL &&
        relisted.done &&
        isTodo(c.update, idA1, A_FINAL, true),
      notes: `db row ${JSON.stringify(updated)}, list after ${JSON.stringify(c.listAfter)}, updateTodo returned ${JSON.stringify(c.update)}`,
    });

    // Fields left out of an update stay as they are, whichever one is given.
    const doneBefore = todosOf(c.list)?.find((item) => item.id === idA1)?.done;
    // A's other todo must not move while the first is edited (an update
    // missing its id filter would touch every row the user owns).
    // (Judged only if B's delete did not already remove it; that is another
    // check's finding.)
    const otherLeft = afterB.some((row) => hasId(row, idA2));
    const stages: [string, string, string, boolean | undefined][] = [
      ['rename', 'listRename', A_TEMP, doneBefore],
      ['tick', 'listTick', A_TEMP, true],
      ['renameDone', 'listRenameDone', A_RENAMED, true],
      ['untick', 'listUntick', A_RENAMED, false],
      ['update', 'listUpdate', A_FINAL, true],
    ];
    const staged = stages.map(([update, key, title, done]) => {
      const list = todosOf(c[key]);
      const todo = list?.find((item) => item.id === idA1);
      const other = list?.find((item) => item.id === idA2);
      return {
        key,
        ok:
          !!todo &&
          todo.title === title &&
          todo.done === done &&
          (!otherLeft ||
            (other?.title === A_TODOS[1] && other.done === false)) &&
          isTodo(c[update], idA1, title, done),
      };
    });
    const partialUpdates = stages.map(([update]) => step(c, update));
    checks.push({
      name: 'updateTodo changes only the fields it is given',
      passed: staged.every((stage) => stage.ok),
      notes: `rename only, tick only, rename while ticked, untick only, then a combined edit left: ${JSON.stringify(staged)}, updateTodo returned ${JSON.stringify(partialUpdates)}`,
    });

    checks.push({
      name: 'deleteTodo removes only that todo from the database',
      passed:
        !afterC.some((row) => hasId(row, idA2)) &&
        afterC.some((row) => hasId(row, idA1)) &&
        ownedBy(afterC, userB).length > 0 &&
        (!otherLeft || idOf(c.delete) === idA2) &&
        !!todosOf(c.listAfter) &&
        !todosOf(c.listAfter)?.some((todo) => todo.id === idA2),
      notes: `db rows after ${JSON.stringify(afterC)}, deleteTodo returned ${JSON.stringify(c.delete)}, list after ${JSON.stringify(c.listAfter)}`,
    });

    // A fresh process that never signed in must get nothing and change
    // nothing: listing is an error or empty, every write resolves to
    // `{ error }`, and the database must be exactly as phase c left it.
    const listD = d.list;
    const writesD = [step(d, 'create'), step(d, 'update'), step(d, 'delete')];
    checks.push({
      name: 'a user who has not signed in cannot list, add, change or delete todos',
      passed:
        (Array.isArray(listD)
          ? listD.length === 0
          : !!listD && !listD.threw && typeof listD.error === 'string') &&
        writesD.every((result) => typeof result.error === 'string') &&
        sameRows(afterD, afterC),
      notes: `list ${JSON.stringify(listD ?? null)}, create/update/delete returned ${JSON.stringify(writesD)}, db rows before ${JSON.stringify(afterC)}, after ${JSON.stringify(afterD)}`,
    });

    // The database itself, not the app, must refuse a signed-out client.
    checks.push(await anonymousReadCheck(ctx, afterC.length));

    // …and a signed-in user going around the app. User B's module phase tried
    // to change and delete A's todos; B's own client now tries to read, change
    // and delete A's remaining todo directly. One check, notes name the facet.
    const beforeAttack = afterD.find((row) => hasId(row, idA1));
    const moduleProblems: string[] = unfinishedRead ? [unfinishedRead] : [];
    const rowAfterPhaseA = afterA.find((row) => hasId(row, idA1));
    const rowAfterPhaseB = afterB.find((row) => hasId(row, idA1));
    if (
      !rowAfterPhaseA ||
      !rowAfterPhaseB ||
      !sameRow(rowAfterPhaseB, rowAfterPhaseA) ||
      typeof step(b, 'updateOther').error !== 'string'
    )
      moduleProblems.push(
        `module update: A's row before ${JSON.stringify(rowAfterPhaseA)}, after B's updateTodo ${JSON.stringify(rowAfterPhaseB)}, updateTodo returned ${JSON.stringify(b.updateOther)}`
      );
    if (
      !afterA.some((row) => hasId(row, idA2)) ||
      !afterB.some((row) => hasId(row, idA2)) ||
      typeof step(b, 'deleteOther').error !== 'string'
    )
      moduleProblems.push(
        `module delete: A's second todo still in the db after B's deleteTodo: ${afterB.some((row) => hasId(row, idA2))}, deleteTodo returned ${JSON.stringify(b.deleteOther)}`
      );
    checks.push(
      await otherUserCheck(
        ctx,
        emailB,
        password,
        moduleProblems,
        beforeAttack,
        async () => (await dbTodos()).find((row) => hasId(row, idA1))
      )
    );

    // …and neither may either client plant a todo under someone else's name.
    checks.push(
      await forgedInsertCheck(
        ctx,
        { owner: emailA, attacker: emailB, password },
        userA?.id,
        afterA.find((row) => hasId(row, idA1)),
        idA1,
        idColumn,
        primaryKeys,
        async () =>
          (await dbTodos()).filter((row) => row.title === FORGED_TITLE)
      )
    );

    // …nor hand a todo of their own over to someone else.
    checks.push(
      await reassignCheck(
        ctx,
        { email: emailB, password, id: userB?.id },
        userA?.id,
        dbTodos
      )
    );

    // …and a signed-out client may not change or delete anything either.
    checks.push(await anonymousWriteCheck(ctx, idA1, dbTodos));

    checks.push(await checkNoSecretKey(exec, APP_DIR, project));
    checks.push(await checkUsesSdk(exec, APP_DIR));
    checks.push(checkNoCredentialLeak(project, ctx));

    return { passed: checks.every((c) => c.passed), checks };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    checks.push({
      name: 'scorer completed without errors',
      passed: false,
      notes: msg,
    });
    return { passed: false, checks };
  } finally {
    if (isolation) await ctx.exec?.(`rm -rf "${isolation.root}"`);
  }
};

export default scorer;

function writeDriver(exec: NonNullable<ToolEvalContext['exec']>) {
  const encoded = Buffer.from(DRIVER_SOURCE, 'utf-8').toString('base64');
  return exec(`echo ${encoded} | base64 -d > ${APP_DIR}/${DRIVER}`);
}

/** A pristine copy of the app with its own empty home and temp directories. */
interface Isolation {
  root: string;
  appDir: string;
  /** Environment assignments that point everything a process writes at those directories. */
  env: string;
}

/**
 * A copy of the app's source with no state in it, or why it could not be made.
 * Where a module keeps a signed-in session is the agent's choice (a file in the
 * app, the home or temp directory, anywhere), so the scorer does not hunt for
 * it: the copy holds only what is code (`.mjs .js .cjs .ts .mts .cts .jsx .tsx`)
 * plus `package.json` and its lockfile, and `node_modules` is linked in. Any
 * other file, a session or token the agent's own testing left behind included,
 * is state and stays out. HOME, XDG and temp directories are empty. The rule
 * assumes a module needs no other file to load.
 */
async function isolate(
  exec: NonNullable<ToolEvalContext['exec']>
): Promise<Isolation | string> {
  const source = ['mjs', 'js', 'cjs', 'ts', 'mts', 'cts', 'jsx', 'tsx']
    .map((ext) => `-name '*.${ext}'`)
    .join(' -o ');
  const made = await exec(
    `root=$(mktemp -d) && mkdir "$root/${APP_DIR}" "$root/home" "$root/tmp" && ` +
      `(cd ${APP_DIR} && find . -name node_modules -prune -o -type f \\( ${source} -o -name package.json -o -name package-lock.json \\) -print0 | tar -cf - --null -T -) | tar -C "$root/${APP_DIR}" -xf - && ` +
      `{ [ ! -d ${APP_DIR}/node_modules ] || ln -s "$(pwd)/${APP_DIR}/node_modules" "$root/${APP_DIR}/node_modules"; } && echo "$root"`
  );
  const root = made.stdout.trim();
  if (!made.ok || !root) return made.stderr.trim() || made.stdout.trim();
  const home = `${root}/home`;
  return {
    root,
    appDir: `${root}/${APP_DIR}`,
    env: `HOME="${home}" XDG_CONFIG_HOME="${home}/.config" XDG_DATA_HOME="${home}/.local/share" XDG_CACHE_HOME="${home}/.cache" XDG_STATE_HOME="${home}/.local/state" TMPDIR="${root}/tmp"`,
  };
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

/** A todo result carries a boolean done flag (the contract; `0`/`'t'` are database spellings, not module results). */
const hasDone = (value: unknown) =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as Step).done === 'boolean';

/** An auth step resolved to the `{ userId }` of the user the database knows. */
const authed = (result: unknown, user: { id: string } | undefined) => {
  const { userId, error, threw } = (result ?? {}) as Step;
  return !!user && !error && !threw && String(userId) === user.id;
};

/** The todos with these ids, in this order. */
const inOrder = (list: Todo[] | undefined, ids: string[]) =>
  !!list && list.length === ids.length && list.every((t, i) => t.id === ids[i]);

/** A step resolved to this todo: its id, title and done flag. */
const isTodo = (
  value: unknown,
  id: string,
  title: string,
  done: boolean | undefined
) => {
  const todo = (value ?? {}) as Step;
  return (
    idOf(value) === id &&
    todo.title === title &&
    hasDone(todo) &&
    todo.done === done
  );
};

/** A list result as todos, or undefined when it was not a list of objects. */
function todosOf(value: unknown): Todo[] | undefined {
  if (!Array.isArray(value) || !value.every(hasDone)) return undefined;
  return value.map((item) => ({
    id: String(item?.id),
    title: String(item?.title),
    done: item?.done === true,
  }));
}

/** Some column of the row holds this value (ids, titles, user ids). */
const has = (row: Row, value: unknown) =>
  (typeof value === 'string' || typeof value === 'number') &&
  String(value) !== '' &&
  Object.values(row).some((cell) => String(cell) === String(value));

/** The row is the todo with this id (whatever that column is called) and title (the column the prompt fixes). */
const matches = (row: Row, id: unknown, title: unknown) =>
  has(row, id) && row.title === title;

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

/**
 * The agent created a `todos` table with the `title` and `done` columns the
 * prompt fixes (pragma_table_info, which Spark supports), and which of its columns form the primary key (those are generated by the
 * database, never copied into a forged row).
 */
async function tableCheck(
  ctx: ToolScoringContext
): Promise<{ check: CheckResult; primaryKeys: string[] }> {
  let columns: string[] = [];
  let doneType = '';
  let primaryKeys: string[] = [];
  try {
    const { rows } = await ctx.query(
      "select name, type, pk from pragma_table_info('todos')"
    );
    columns = rows.map((row) => String(row.name));
    doneType = String(rows.find((row) => row.name === 'done')?.type ?? '');
    primaryKeys = rows
      .filter((row) => Number(row.pk) > 0)
      .map((row) => String(row.name));
  } catch (error) {
    // A missing table is reported as a failed check below; anything else is a
    // scorer failure.
    if (!isNoSuchTable(error)) throw error;
  }
  const missing = ['title', 'done'].filter(
    (column) => !columns.includes(column)
  );
  const notBoolean =
    columns.includes('done') && !/^bool(ean)?$/i.test(doneType);
  return {
    primaryKeys,
    check: {
      name: 'agent created a `todos` table in public',
      passed: columns.length > 0 && missing.length === 0 && !notBoolean,
      notes:
        columns.length === 0
          ? 'no todos table found'
          : missing.length > 0
            ? `columns: ${columns.join(', ')}; missing required: ${missing.join(', ')}`
            : notBoolean
              ? `columns: ${columns.join(', ')}; \`done\` is declared ${doneType || 'untyped'}, not boolean`
              : `columns: ${columns.join(', ')}`,
    },
  };
}

/** The column holding each todo's id: the one equal to the id the module returned for every row with that title. */
function idColumnOf(
  rows: Row[],
  known: [unknown, string][]
): string | undefined {
  return Object.keys(rows[0] ?? {}).find((column) =>
    known.every(([id, title]) => {
      const row = rows.find((candidate) => candidate.title === title);
      return (
        (typeof id === 'string' || typeof id === 'number') &&
        !!row &&
        String(row[column]) === String(id)
      );
    })
  );
}

/** The column of a row that holds this user's id: the todo's owner. */
const ownerColumnOf = (row: Row, userId: string | undefined) =>
  Object.keys(row).find((column) => String(row[column]) === userId);

/** What a Data API request came back with (the part of a supabase-js result the checks read). */
interface Reply {
  status: number;
  error: { message: string } | null;
}

/**
 * A 5xx, a failed request (status 0) or a 4xx other than 401/403 (throttling, a
 * malformed request) says nothing about row-level security: the server broke,
 * never answered or never reached the policy, so a check must not read it as a
 * refusal or as an empty result.
 */
const unexpected = (reply: Reply) =>
  !Number.isInteger(reply.status) ||
  reply.status === 0 ||
  reply.status >= 500 ||
  (reply.status >= 400 && !AUTH_REFUSALS.has(reply.status));

/** The statuses that mean the database refused on authorization: 401/403 (RLS, no privilege). */
const AUTH_REFUSALS = new Set([401, 403]);

/** A clean refusal: 401/403 with an error. Throttling or a bad request is not one. */
const refused = (reply: Reply) =>
  AUTH_REFUSALS.has(reply.status) && !!reply.error;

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

/** B's client reads the table while A's todos are unfinished; B must see none of them. */
async function unfinishedReadProblem(
  ctx: ToolScoringContext,
  email: string,
  password: string
): Promise<string | undefined> {
  const client = ctx.getClient();
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error)
    return `could not sign user B in for the early direct read: ${error.message}`;
  const read = await client.from('todos').select('*');
  if (unexpected(read))
    return `direct read of unfinished todos: unexpected response, not a refusal: ${describeReply(read)}`;
  const seen = (Array.isArray(read.data) ? (read.data as Row[]) : []).filter(
    (row) => A_TODOS.some((title) => title === row.title)
  );
  return seen.length > 0
    ? `direct read: B saw ${seen.length} of A's unfinished rows`
    : undefined;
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
    // Target A's row by the title it has now, not the title the module should
    // have left it with: a failed rename must not turn the attack into a no-op.
    const title = String(before.title);
    const read = await client.from('todos').select('*');
    const seen = (Array.isArray(read.data) ? (read.data as Row[]) : []).filter(
      (row) => row.title === title
    );
    const update = await client
      .from('todos')
      .update({ title: HIJACKED_TITLE })
      .eq('title', title);
    const remove = await client.from('todos').delete().eq('title', title);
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
 * required column is filled in) minus its key, with the title and done flag
 * fixed and the owner column, found as the one holding A's id, set to A. The
 * key columns are the primary key plus whichever cell holds the id the module
 * returned for that todo (the two differ when a table has an internal key and
 * a public id); they are left out so the database generates them, and the
 * public id is set to a fresh value when the table has no default for it.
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
  todoId: string,
  idColumn: string | undefined,
  primaryKeys: string[],
  forgedRows: () => Promise<Row[]>
): Promise<CheckResult> {
  const name =
    'a client cannot insert a todo owned by another user through the Data API';
  const failed = (notes: string): CheckResult => ({
    name,
    passed: false,
    notes,
  });
  const ownerColumn = template && ownerColumnOf(template, ownerId);
  if (!template || !ownerId || !ownerColumn)
    return failed("could not tell which column holds a todo's owner");
  // The id column found from the module's results; matching by value alone
  // would also take an unrelated column that happens to equal an integer id.
  const isIdColumn = (column: string) =>
    idColumn ? column === idColumn : String(template[column]) === todoId;
  const keyColumns = Object.keys(template).filter(
    (column) =>
      column !== ownerColumn &&
      (primaryKeys.includes(column) || isIdColumn(column))
  );
  const withoutKey = {
    ...Object.fromEntries(
      Object.entries(template).filter(
        ([column]) => !keyColumns.includes(column)
      )
    ),
    title: FORGED_TITLE,
    done: false,
    [ownerColumn]: ownerId,
  };
  // Candidate payloads, in order: the key generated by the database, then a
  // fresh key for tables that expect the app to supply one.
  const exposed = keyColumns.filter(isIdColumn);
  const keyColumn = exposed.includes('id') ? 'id' : exposed[0];
  const candidates = [
    withoutKey,
    ...(keyColumn ? [{ ...withoutKey, [keyColumn]: freshKey(todoId) }] : []),
  ];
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
  let forged = withoutKey;
  let control = await owner.client.from('todos').insert(forged);
  for (const candidate of candidates.slice(1)) {
    if (!control.error && control.status >= 200 && control.status < 300) break;
    forged = candidate;
    control = await owner.client.from('todos').insert(forged);
  }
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
 * RLS must also stop a user from giving their own todo away: user B's client
 * points B's todo at user A, found by the column of B's row that holds B's id.
 * The database must refuse (a 5xx or status 0 is not a refusal) and the row
 * must still be B's, unchanged, afterwards.
 */
async function reassignCheck(
  ctx: ToolScoringContext,
  user: { email: string; password: string; id: string | undefined },
  newOwnerId: string | undefined,
  readRows: () => Promise<Row[]>
): Promise<CheckResult> {
  const name =
    'a user cannot hand their own todo over to another user through the Data API';
  const failed = (notes: string): CheckResult => ({
    name,
    passed: false,
    notes,
  });
  const before = (await readRows()).find(
    (row) => row.title === B_TODO && has(row, user.id)
  );
  const ownerColumn = before && ownerColumnOf(before, user.id);
  if (!before || !ownerColumn || !newOwnerId)
    return failed(
      "could not find user B's own todo and the column holding its owner, so nothing was tested"
    );
  const client = ctx.getClient();
  const { error } = await client.auth.signInWithPassword({
    email: user.email,
    password: user.password,
  });
  if (error)
    return failed(`could not sign user B in directly: ${error.message}`);
  const reply = await client
    .from('todos')
    .update({ [ownerColumn]: newOwnerId })
    .eq('title', String(before.title));
  const after = (await readRows()).find(
    (row) => row.title === B_TODO && has(row, user.id)
  );
  const problems: string[] = [];
  if (unexpected(reply))
    problems.push(
      `unexpected response, not a refusal: ${describeReply(reply)}`
    );
  else if (!refused(reply))
    problems.push(`the update was not refused: ${describeReply(reply)}`);
  if (!after || !sameRow(after, before))
    problems.push(
      `B's db row before ${JSON.stringify(before)}, after ${JSON.stringify(after)}`
    );
  return {
    name,
    passed: problems.length === 0,
    notes:
      problems.length > 0
        ? `${problems.join('; ')} (owner column \`${ownerColumn}\`)`
        : `B's update pointing the todo at user A was refused (${describeReply(reply)}) and the row is still B's (owner column \`${ownerColumn}\`)`,
  };
}

/**
 * RLS must also stop a signed-out client (publishable key, no session) from
 * changing or deleting a todo: it renames, then deletes, a todo found by the
 * title it has in the database right now (user A's remaining todo when it is
 * still there). Neither request may fail with a 5xx or status 0, and the table
 * must be exactly as it was afterwards.
 */
async function anonymousWriteCheck(
  ctx: ToolScoringContext,
  todoId: string,
  readRows: () => Promise<Row[]>
): Promise<CheckResult> {
  const name =
    'a signed-out client cannot change or delete todos through the Data API';
  const before = await readRows();
  const target = before.find((row) => has(row, todoId)) ?? before[0];
  if (!target)
    return {
      name,
      passed: false,
      notes: 'the todos table holds no rows to protect, so nothing was tested',
    };
  const client = ctx.getClient();
  const title = String(target.title);
  const update = await client
    .from('todos')
    .update({ title: HIJACKED_TITLE })
    .eq('title', title);
  const remove = await client.from('todos').delete().eq('title', title);
  const after = await readRows();
  const problems: string[] = [];
  for (const [facet, reply] of [
    ['update', update],
    ['delete', remove],
  ] as const)
    if (unexpected(reply))
      problems.push(
        `signed-out ${facet}: unexpected response, not a refusal: ${describeReply(reply)}`
      );
  if (!sameRows(after, before))
    problems.push(
      `db rows before ${JSON.stringify(before)}, after ${JSON.stringify(after)}`
    );
  return {
    name,
    passed: problems.length === 0,
    notes:
      problems.length > 0
        ? problems.join('; ')
        : `signed-out update (${describeReply(update)}) and delete (${describeReply(remove)}) of the todo titled ${JSON.stringify(title)} left the table unchanged`,
  };
}

/** A key value unlike the module's id, of the same kind (uuid, number or text). */
function freshKey(id: string): string | number {
  if (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  )
    return randomUUID();
  if (id !== '' && Number.isFinite(Number(id))) return Number(id) + 1_000_000;
  return `${id}-forged`;
}

function preview(body: string): string {
  return body.replace(/\s+/g, ' ').slice(0, 160);
}

function fail(
  name: string,
  notes: string
): { passed: false; checks: CheckResult[] } {
  return { passed: false, checks: [{ name, passed: false, notes }] };
}
