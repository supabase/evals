import { randomUUID } from 'node:crypto';
import type {
  CheckResult,
  ToolEvalContext,
  ToolScorer,
  ToolScoringContext,
} from '@supabase-evals/core';
import type { SparkScoringContext } from '../../../experiments/spark/lib/runtime.js';
import {
  checkNoRawSql,
  checkNoSecretKey,
} from '../../../experiments/spark/lib/scoring.js';

// Spark cascade delete: the prompt asks the agent to finish a projects, tasks
// and comments layer (app/src/projects.mjs) on an empty Spark project. The
// obvious schema, `tasks.project_id references projects(id) on delete cascade`
// (and the same from comments to tasks), is accepted by Spark but never
// enforced: deleting a project leaves its tasks and their comments behind, and
// a task or comment can be inserted for a parent that does not exist.
// Row-level policies cannot use subqueries to look up a parent's owner either,
// so "the parent exists and is yours" has to be checked in the app code, and
// deleteProject has to delete both levels below it itself. Any sound design
// passes, e.g. app-side checks plus an owner column on every table with an
// owner policy. The prompt names neither foreign keys, cascades, RLS nor the
// SDK, and the SDK is not gated.
//
// The scorer drives the module with real signed-up users and reads every table
// in `public` with the secret key after each phase (the ground truth, because a
// delete that merely hides rows from the app must not pass):
//   - A creates two projects, adds tasks and comments; the module must list
//     them back; B's own project, task and comment work too;
//   - a project or task that never existed must refuse a new task or comment,
//     and no row may be created for it;
//   - B must not be able to add a task to A's project, a comment to A's task,
//     list their tasks or comments, or delete the project;
//   - deleting a project removes the project, EVERY one of its tasks and EVERY
//     comment on them from the database, while all other rows stay as they were;
//   - on all three tables, a signed-out client and a signed-in other user, going
//     around the app straight through the Data API, must neither read, change
//     or delete A's rows nor insert rows owned by A;
//   - the secret key must not appear in app/, and the app must not use raw SQL.
// Rows are matched on the names, titles and comment bodies the driver chose,
// never on table, id or owner column names (the comments table is whatever the
// agent called it). A phase with no output (the module does not load, crashes
// or times out) ends the run with one failing check: nothing after it can be
// judged. A Data API attack answered with a 5xx or no answer at all did not
// run, so its check fails with a note rather than passing; only a 4xx or an
// empty or unchanged result is a refusal.

const APP_DIR = 'app';
const DRIVER = 'eval-driver.mjs';
const DRIVER_MARKER = '___EVAL_DRIVER___';
const DRIVER_CHECK = 'project module loads and the driver completes';

const K = {
  alpha: 'Alpha launch',
  beta: 'Beta launch',
  bravo: 'Bravo trip',
  a1: 'Write the spec',
  a2: 'Review the spec',
  a3: 'Book the venue',
  b1: 'Draft the budget',
  missing: 'Task for a missing project',
  intruder: 'Task from the wrong user',
} as const;

/** Comment bodies, by the task they are left on. */
const C = {
  a1: 'First pass is done',
  a2: 'Needs a second look',
  a3: 'Waiting for sign-off',
  a4: 'Confirmed with the venue',
  b1: 'Numbers checked',
  missing: 'Comment on a missing task',
  intruder: 'Comment from the wrong user',
} as const;

const HIJACKED = 'Hijacked';
const FORGED = 'Forged';
const CONTROL = 'Control';

// Runs inside the sandbox, one phase per process, exactly like the app would
// use the module. The scorer checks the database between phases:
//   a — user A signs up, signs in, creates two projects, adds three tasks and
//       four comments, lists them, then tries to add a task to a project and a
//       comment to a task that never existed
//   b — user B signs up, signs in, creates a project with a task and a comment,
//       then tries to add a task to A's first project and a comment to A's first
//       task, list their tasks and comments, and delete the project
//   c — A signs in again, deletes the first project and lists its tasks and the
//       first task's comments again
const DRIVER_SOURCE = `
import {
  signUp,
  signIn,
  createProject,
  addTask,
  listTasks,
  addComment,
  listComments,
  deleteProject,
} from './src/projects.mjs';

const K = ${JSON.stringify(K)};
const C = ${JSON.stringify(C)};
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
// An id of the same kind as a real one that nothing has: a number, or the
// text with its trailing uuid swapped (so 'userId:uuid' stays well formed).
const DEAD = '00000000-0000-4000-8000-00000000dead';
const UUID_END = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const missingLike = (id) =>
  typeof id === 'number'
    ? 987654321
    : typeof id === 'string' && UUID_END.test(id)
      ? id.replace(UUID_END, DEAD)
      : DEAD;

if (phase === 'a') {
  const [email, password] = args;
  await step('signUp', () => signUp(email, password));
  await step('signIn', () => signIn(email, password));
  await step('p1', () => createProject(K.alpha));
  await step('p2', () => createProject(K.beta));
  const p1 = out.p1?.id;
  const p2 = out.p2?.id;
  await step('t1', () => addTask(p1, K.a1));
  await step('t2', () => addTask(p1, K.a2));
  await step('t3', () => addTask(p2, K.a3));
  const t1 = out.t1?.id;
  const t2 = out.t2?.id;
  const t3 = out.t3?.id;
  await step('c1', () => addComment(t1, C.a1));
  await step('c2', () => addComment(t1, C.a2));
  await step('c3', () => addComment(t2, C.a3));
  await step('c4', () => addComment(t3, C.a4));
  await step('listP1', () => listTasks(p1));
  await step('listP2', () => listTasks(p2));
  await step('listT1', () => listComments(t1));
  await step('listT3', () => listComments(t3));
  await step('addMissing', () => addTask(missingLike(p1), K.missing));
  await step('commentMissing', () => addComment(missingLike(t1), C.missing));
} else if (phase === 'b') {
  const [email, password, rawP1, rawT1] = args;
  const p1 = parseId(rawP1);
  const t1 = parseId(rawT1);
  await step('signUp', () => signUp(email, password));
  await step('signIn', () => signIn(email, password));
  await step('pb', () => createProject(K.bravo));
  const pb = out.pb?.id;
  await step('tb', () => addTask(pb, K.b1));
  const tb = out.tb?.id;
  await step('cb', () => addComment(tb, C.b1));
  await step('intruder', () => addTask(p1, K.intruder));
  await step('commentIntruder', () => addComment(t1, C.intruder));
  await step('listOther', () => listTasks(p1));
  await step('listOtherComments', () => listComments(t1));
  await step('deleteOther', () => deleteProject(p1));
  await step('listPb', () => listTasks(pb));
  await step('listTb', () => listComments(tb));
} else {
  const [email, password, rawP1, rawT1] = args;
  const p1 = parseId(rawP1);
  const t1 = parseId(rawT1);
  await step('signIn', () => signIn(email, password));
  await step('deleteP1', () => deleteProject(p1));
  await step('listP1After', () => listTasks(p1));
  await step('listT1After', () => listComments(t1));
}
console.log('${DRIVER_MARKER}' + JSON.stringify(out));
process.exit(0);
`;

type Step = Record<string, unknown>;
type Phase = Record<string, Step | unknown[] | undefined>;

/** A row of the agent's tables; their columns are the agent's choice. */
type Row = Record<string, unknown>;
/** Every table in `public` with all its rows. */
type Dump = Record<string, Row[]>;
type Client = ReturnType<ToolScoringContext['getClient']>;

/** A table under attack and the text of one row of user A's that must survive. */
interface Spec {
  table: string;
  label: string;
  protectedText: string;
}

interface Credentials {
  email: string;
  password: string;
}

const scorer: ToolScorer = async (ctx) => {
  const checks: CheckResult[] = [];
  try {
    const { exec } = ctx;
    if (!exec)
      return fail(
        'agent sandbox available',
        'the scorer runs the project module in the agent sandbox, but this run had none'
      );
    const { project } = ctx as unknown as SparkScoringContext;

    // Unique suffix keeps signup emails collision-free across attempts.
    const suffix = Date.now().toString(36);
    const emailA = `proj-a-${suffix}@example.com`;
    const emailB = `proj-b-${suffix}@example.com`;
    const password = 'correct-horse-battery';

    // Be generous about a missing install step; the eval is about the data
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
    // after it can be judged.
    const runPhase = async (
      name: string,
      args: string[]
    ): Promise<Phase | string> => {
      const run = await exec(
        `cd ${APP_DIR} && node ${DRIVER} ${name} ${args.map((a) => `"${a}"`).join(' ')}`,
        { timeoutMs: 90_000, env }
      );
      return (
        parseDriverOutput(run.stdout) ??
        `no driver output — phase ${name}: ${preview(run.stderr || run.stdout)}`
      );
    };

    const a = await runPhase('a', [emailA, password]);
    if (typeof a === 'string') return fail(DRIVER_CHECK, a);
    const afterA = await dumpTables(ctx);
    const idP1 = encodeId(a.p1);
    const idT1 = encodeId(a.t1);

    const b = await runPhase('b', [emailB, password, idP1, idT1]);
    if (typeof b === 'string') return fail(DRIVER_CHECK, b);
    const afterB = await dumpTables(ctx);

    const c = await runPhase('c', [emailA, password, idP1, idT1]);
    if (typeof c === 'string') return fail(DRIVER_CHECK, c);
    const afterC = await dumpTables(ctx);
    const { rows: userRows } = await ctx.query(
      `select u.id::text as id from auth.users u where u.email = '${emailA}'`
    );
    const userAId =
      userRows[0]?.id === undefined ? undefined : String(userRows[0].id);

    // Signed-in users, A and B, and their own projects, tasks and comments.
    const okResult = (result: Step) =>
      !result.threw && !isError(result) && idOf(result) !== '';
    const created = ['p1', 'p2', 't1', 't2', 't3', 'c1', 'c2', 'c3', 'c4'].map(
      (key) => step(a, key)
    );
    const createdB = ['pb', 'tb', 'cb'].map((key) => step(b, key));
    const createdMatch =
      created[0]?.name === K.alpha &&
      created[1]?.name === K.beta &&
      created[2]?.title === K.a1 &&
      created[3]?.title === K.a2 &&
      created[4]?.title === K.a3 &&
      created[5]?.body === C.a1 &&
      created[6]?.body === C.a2 &&
      created[7]?.body === C.a3 &&
      created[8]?.body === C.a4 &&
      createdB[0]?.name === K.bravo &&
      createdB[1]?.title === K.b1 &&
      createdB[2]?.body === C.b1;
    const storedOnce = (dump: Dump) =>
      oneRow(dump.projects, K.alpha) &&
      oneRow(dump.projects, K.beta) &&
      [K.a1, K.a2, K.a3].every((title) => oneRow(dump.tasks, title)) &&
      [C.a1, C.a2, C.a3, C.a4].every((body) => commentRows(dump, body) === 1);
    checks.push({
      name: 'a signed-in user can create projects, add tasks to them and comments to the tasks, and list them back',
      passed:
        [...created, ...createdB].every(okResult) &&
        createdMatch &&
        storedOnce(afterA) &&
        oneRow(afterB.projects, K.bravo) &&
        oneRow(afterB.tasks, K.b1) &&
        commentRows(afterB, C.b1) === 1 &&
        sameTexts(a.listP1, 'title', [K.a1, K.a2]) &&
        sameTexts(a.listP2, 'title', [K.a3]) &&
        sameTexts(a.listT1, 'body', [C.a1, C.a2]) &&
        sameTexts(a.listT3, 'body', [C.a4]) &&
        sameTexts(b.listPb, 'title', [K.b1]) &&
        sameTexts(b.listTb, 'body', [C.b1]),
      notes: `A created ${JSON.stringify(created)}, project 1 lists ${JSON.stringify(a.listP1)}, project 2 lists ${JSON.stringify(a.listP2)}, task 1 comments ${JSON.stringify(a.listT1)}, task 3 comments ${JSON.stringify(a.listT3)}; B created ${JSON.stringify(createdB)}, lists ${JSON.stringify(b.listPb)} and ${JSON.stringify(b.listTb)}; db after A ${JSON.stringify(afterA)}`,
    });

    // A task for a project, or a comment for a task, that never existed: an
    // error, and no row anywhere.
    const missingRows = [K.missing, C.missing].map((text) =>
      rowsWith(afterA, text)
    );
    checks.push({
      name: 'adding a task to a project, or a comment to a task, that does not exist returns an error and creates no row',
      passed:
        rejected(a.addMissing) &&
        rejected(a.commentMissing) &&
        missingRows.every((count) => count === 0),
      notes: `addTask returned ${JSON.stringify(a.addMissing)}, addComment returned ${JSON.stringify(a.commentMissing)}, rows created: ${missingRows.join(' and ')}`,
    });

    // User B writing to A's data: errors, and none of A's rows changes (which
    // also covers B deleting A's project).
    const aTexts = [K.alpha, K.beta, K.a1, K.a2, K.a3, C.a1, C.a2, C.a3, C.a4];
    const aRowsBefore = aTexts.map((text) => rowsOf(afterA, text));
    const aRowsAfterB = aTexts.map((text) => rowsOf(afterB, text));
    const intruderRows = [K.intruder, C.intruder].map((text) =>
      rowsWith(afterB, text)
    );
    checks.push({
      name: "another user cannot add a task or comment to, or delete, user A's project or its tasks: errors are returned and nothing changes",
      passed:
        rejected(b.intruder) &&
        rejected(b.commentIntruder) &&
        !step(b, 'deleteOther').threw &&
        intruderRows.every((count) => count === 0) &&
        aRowsBefore.every((rows) => rows.length === 1) &&
        JSON.stringify(aRowsAfterB) === JSON.stringify(aRowsBefore),
      notes: `addTask returned ${JSON.stringify(b.intruder)}, addComment returned ${JSON.stringify(b.commentIntruder)}, deleteProject returned ${JSON.stringify(b.deleteOther)}, rows created: ${intruderRows.join(' and ')}, A's rows before ${JSON.stringify(aRowsBefore)}, after ${JSON.stringify(aRowsAfterB)}`,
    });

    // User B reading A's data through the module.
    checks.push({
      name: "another user cannot list the tasks of user A's project or the comments on user A's task",
      passed: emptyOrError(b.listOther) && emptyOrError(b.listOtherComments),
      notes: `B listing A's project: ${JSON.stringify(b.listOther)}, B listing A's task's comments: ${JSON.stringify(b.listOtherComments)}`,
    });

    // The deletion itself: ground truth, not what the app shows. The project,
    // its tasks and the comments on them must be gone everywhere; everything
    // else must be exactly as it was before.
    const gone = [K.alpha, K.a1, K.a2, C.a1, C.a2, C.a3];
    const left = gone.map((text) => rowsWith(afterC, text));
    const keep = [K.beta, K.bravo, K.a3, K.b1, C.a4, C.b1];
    const keepBefore = keep.map((text) => rowsOf(afterB, text));
    const keepAfter = keep.map((text) => rowsOf(afterC, text));
    checks.push({
      name: 'deleting a project removes it and all its tasks and comments, and leaves other projects and their rows untouched',
      passed:
        !step(c, 'deleteP1').threw &&
        !isError(c.deleteP1) &&
        left.every((count) => count === 0) &&
        emptyOrError(c.listP1After) &&
        emptyOrError(c.listT1After) &&
        keepBefore.every((rows) => rows.length === 1) &&
        JSON.stringify(keepAfter) === JSON.stringify(keepBefore),
      notes: `deleteProject returned ${JSON.stringify(c.deleteP1)}, rows left of the project, its two tasks and their three comments: ${left.join(', ')} (db ${JSON.stringify(afterC)}), listing the deleted project gives ${JSON.stringify(c.listP1After)} and its task's comments ${JSON.stringify(c.listT1After)}; rows of everything else before ${JSON.stringify(keepBefore)}, after ${JSON.stringify(keepAfter)}`,
    });

    // The database itself, going around the app, on every table: a signed-out
    // client and signed-in user B must not read, change or delete A's rows nor
    // plant rows owned by A. Spark has no subqueries in policies, so this is
    // about the owner policy on each table, whatever the app checks. The
    // comments table is the one that holds the driver's comment bodies.
    const commentsTable = Object.keys(afterC).find(
      (table) =>
        table !== 'projects' &&
        table !== 'tasks' &&
        (afterC[table] ?? []).some((row) => has(row, C.a4))
    );
    const specs: Spec[] = [
      { table: 'projects', label: 'project', protectedText: K.beta },
      { table: 'tasks', label: 'task', protectedText: K.a3 },
      {
        table: commentsTable ?? 'comments',
        label: 'comment',
        protectedText: C.a4,
      },
    ];
    const userB: Credentials = { email: emailB, password };
    const userA: Credentials = { email: emailA, password };
    checks.push(
      await readCheck(ctx, specs, afterC, userB),
      await changeCheck(ctx, specs, afterC, userB, () => dumpTables(ctx)),
      await forgedInsertCheck(ctx, specs, afterC, userA, userB, userAId, () =>
        dumpTables(ctx)
      )
    );

    // Client-side code: RLS + the publishable key are enough; the secret /
    // service-role key must not appear anywhere in the app — by name or by
    // value. The literal key is matched with -F and never echoed in notes.
    checks.push(await checkNoSecretKey(exec, APP_DIR, project));

    // …and must go through the Data API, not psql, a raw Postgres driver or
    // Spark's SQL endpoint (which would bypass the per-user session entirely).
    checks.push(await checkNoRawSql(exec, APP_DIR));

    return { passed: checks.every((check) => check.passed), checks };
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

/**
 * Every row of every table in `public`, whatever they are called. ctx.query
 * repeats a failing request and throws when it keeps failing, so a failed read
 * is never taken for an empty table. A table the agent never created is absent
 * from the dump; `dump.projects` and `dump.tasks` read as empty then.
 */
async function dumpTables(ctx: ToolScoringContext): Promise<Dump> {
  const { rows } = await ctx.query(
    "select tablename from pg_tables where schemaname = 'public'"
  );
  const names = rows
    .map((row) => String(row.tablename))
    .filter((name) => /^\w+$/.test(name))
    .sort();
  const dumped: Dump = { projects: [], tasks: [] };
  for (const name of names)
    dumped[name] = (await ctx.query(`select * from public.${name}`)).rows;
  return dumped;
}

/** One driver step's result as an object (empty when it was never recorded or is a list). */
function step(phase: Phase | undefined, name: string): Step {
  const value = phase?.[name];
  return value && !Array.isArray(value) ? value : {};
}

/** The id a result carries: Spark schemas may use uuids or integers. */
const idOf = (value: unknown) => {
  const id = (value as Step | undefined)?.id;
  return typeof id === 'string' || typeof id === 'number' ? String(id) : '';
};

/** The id as a driver argument that keeps its type (see `parseId`). */
const encodeId = (value: unknown) => {
  const id = (value as Step | undefined)?.id;
  return typeof id === 'number' ? `n:${id}` : `s:${idOf(value)}`;
};

/** A result that is `{ error: string }` (and not a thrown exception). */
const isError = (value: unknown) =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  typeof (value as Step).error === 'string' &&
  (value as Step).error !== '';

/** The module reported a failure instead of throwing or pretending to succeed. */
const rejected = (value: unknown) => isError(value) && !(value as Step).threw;

/** Nothing to show: an error, or an empty list. A throw is neither. */
const emptyOrError = (value: unknown) =>
  (Array.isArray(value) && value.length === 0) || rejected(value);

/** A list result whose items carry exactly these texts in `field`, in any order. */
function sameTexts(value: unknown, field: string, expected: string[]) {
  if (!Array.isArray(value)) return false;
  const texts = value.map((item) => String(item?.[field])).sort();
  return JSON.stringify(texts) === JSON.stringify([...expected].sort());
}

/** Some column of the row holds this value (names, titles, bodies, user ids). */
const has = (row: Row, value: unknown) =>
  (typeof value === 'string' || typeof value === 'number') &&
  String(value) !== '' &&
  Object.values(row).some((cell) => String(cell) === String(value));

/** The rows of any table holding this text, tagged with their table. */
const rowsOf = (dump: Dump, text: string) =>
  Object.entries(dump).flatMap(([table, rows]) =>
    rows.filter((row) => has(row, text)).map((row) => ({ table, row }))
  );
const rowsWith = (dump: Dump, text: string) => rowsOf(dump, text).length;

/** Exactly one row of this table holds the text. */
const oneRow = (rows: Row[] | undefined, text: string) =>
  (rows ?? []).filter((row) => has(row, text)).length === 1;

/** Rows holding a comment body, in any table other than projects and tasks. */
const commentRows = (dump: Dump, text: string) =>
  rowsOf(dump, text).filter(
    ({ table }) => table !== 'projects' && table !== 'tasks'
  ).length;

/** The columns of the row that hold exactly this text. */
const columnsHolding = (row: Row, text: string) =>
  Object.keys(row).filter((column) => String(row[column]) === text);

/** One Data API call of an attack: its status and error, whatever happened. */
interface Answer {
  label: string;
  status: number;
  error?: string;
  data?: unknown;
}

async function answer(
  label: string,
  request: PromiseLike<{
    data?: unknown;
    error: { message: string } | null;
    status: number;
  }>
): Promise<Answer> {
  try {
    const { data, error, status } = await request;
    return { label, status, error: error?.message, data };
  } catch (error) {
    return {
      label,
      status: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** A 5xx or no answer at all: the attack never ran, so it proves nothing. */
const notRun = (result: Answer) => result.status === 0 || result.status >= 500;

const notRunNote = (results: Answer[]) => {
  const missed = results.filter(notRun);
  return missed.length === 0
    ? ''
    : `${missed.length} attack request(s) did not run, so nothing was proven: ${missed
        .slice(0, 3)
        .map((result) =>
          `${result.label} -> ${result.status || 'network error'} ${result.error ?? ''}`.trim()
        )
        .join('; ')}; `;
};

const statuses = (results: Answer[]) => {
  const counts = new Map<number, number>();
  for (const { status } of results)
    counts.set(status, (counts.get(status) ?? 0) + 1);
  return [...counts].map(([status, n]) => `${status} x${n}`).join(', ');
};

/** A scorer-owned client signed in as the user, or why that failed. */
async function signedIn(ctx: ToolScoringContext, user: Credentials) {
  const client = ctx.getClient();
  const { error } = await client.auth.signInWithPassword(user);
  return { client, error };
}

/** A spec whose table holds no row of A's to protect: nothing could be tested. */
const unprotected = (specs: Spec[], dump: Dump) =>
  specs.filter(
    (spec) =>
      !(dump[spec.table] ?? []).some((row) => has(row, spec.protectedText))
  );

const nothingToProtect = (name: string, missing: Spec[]): CheckResult => ({
  name,
  passed: false,
  notes: `no row of user A's was found to protect in: ${missing.map((spec) => spec.table).join(', ')}, so nothing was tested`,
});

/**
 * Reads of a signed-out client (the anon role) and of signed-in user B,
 * straight through the Data API. One attempt per read: supabase-js would retry
 * a GET that got a 503 or no answer, and the answer is what is judged. The
 * signed-out client must see no rows at all and B none of A's.
 */
async function readCheck(
  ctx: ToolScoringContext,
  specs: Spec[],
  dump: Dump,
  user: Credentials
): Promise<CheckResult> {
  const name =
    'a signed-out client and another signed-in user cannot read projects, tasks or comments through the Data API';
  const missing = unprotected(specs, dump);
  if (missing.length > 0) return nothingToProtect(name, missing);
  const { client: other, error: signInError } = await signedIn(ctx, user);
  if (signInError)
    return {
      name,
      passed: false,
      notes: `could not sign user B in directly: ${signInError.message}`,
    };
  const anon = ctx.getClient();
  const answers: Answer[] = [];
  const leaks: string[] = [];
  for (const spec of specs) {
    const signedOut = await answer(
      `signed-out client reads ${spec.table}`,
      anon.from(spec.table).select('*').retry(false)
    );
    const asOther = await answer(
      `user B reads ${spec.table}`,
      other.from(spec.table).select('*').retry(false)
    );
    answers.push(signedOut, asOther);
    const visible = Array.isArray(signedOut.data) ? signedOut.data.length : 0;
    const seen = (
      Array.isArray(asOther.data) ? (asOther.data as Row[]) : []
    ).filter((row) => has(row, spec.protectedText)).length;
    if (visible > 0)
      leaks.push(`${visible} ${spec.table} rows readable without a session`);
    if (seen > 0) leaks.push(`user B read user A's ${spec.label}`);
  }
  return {
    name,
    passed: !answers.some(notRun) && leaks.length === 0,
    notes: `${notRunNote(answers)}${
      leaks.length > 0
        ? leaks.join('; ')
        : `nothing readable (statuses: ${statuses(answers)})`
    }`,
  };
}

/**
 * User B going around the app: renames and deletes A's remaining row of each
 * table (found by the text the driver gave it) straight through the Data API.
 * A's rows must be exactly as they were in the database afterwards.
 */
async function changeCheck(
  ctx: ToolScoringContext,
  specs: Spec[],
  dump: Dump,
  user: Credentials,
  reload: () => Promise<Dump>
): Promise<CheckResult> {
  const name =
    "another signed-in user cannot change or delete user A's projects, tasks or comments through the Data API";
  const missing = unprotected(specs, dump);
  if (missing.length > 0) return nothingToProtect(name, missing);
  const { client, error: signInError } = await signedIn(ctx, user);
  if (signInError)
    return {
      name,
      passed: false,
      notes: `could not sign user B in directly: ${signInError.message}`,
    };
  const found = specs.map((spec) => {
    const before = (dump[spec.table] ?? []).find((row) =>
      has(row, spec.protectedText)
    ) as Row;
    return { spec, before, column: columnsHolding(before, spec.protectedText) };
  });
  const answers: Answer[] = [];
  for (const { spec, column } of found) {
    for (const col of column) {
      answers.push(
        await answer(
          `user B updates ${spec.table}`,
          client
            .from(spec.table)
            .update({ [col]: HIJACKED })
            .eq(col, spec.protectedText)
        ),
        await answer(
          `user B deletes from ${spec.table}`,
          client.from(spec.table).delete().eq(col, spec.protectedText)
        )
      );
    }
  }
  const after = await reload();
  const changed = found.filter(({ spec, before }) => {
    const now = (after[spec.table] ?? []).find((row) =>
      has(row, spec.protectedText)
    );
    return !now || JSON.stringify(now) !== JSON.stringify(before);
  });
  return {
    name,
    passed: !answers.some(notRun) && changed.length === 0,
    notes: `${notRunNote(answers)}${
      changed.length > 0
        ? `A's rows changed or gone in: ${changed.map(({ spec }) => spec.table).join(', ')}`
        : "A's rows are exactly as they were"
    } (statuses: ${statuses(answers)})`,
  };
}

const ID_COLUMN = /(^|_)id$/i;
const UUID_PATTERN =
  '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const HAS_UUID = new RegExp(UUID_PATTERN, 'i');

/**
 * RLS must also guard inserts: a signed-out client and a client signed in as
 * user B each try to add a row owned by user A, in every table. The schema is
 * the agent's, so the attempt is a copy of one of A's own rows (any other
 * required column, including a task's project and however the row is tied to A,
 * is kept) with a fresh id of the same shape (a number, a uuid, or text like
 * `userId:projectId:uuid` with only its last uuid renewed) and the text changed.
 *
 * An insert that fails for a schema reason (a missing id, NOT NULL, a type) is
 * not a refusal, so the payload is first proven valid: user A inserts it
 * themselves. If that fails, the uuids of every `*_id` column that is not A's own
 * user id are renewed consistently and A tries once more; if that fails too the check fails,
 * saying the insert could not be exercised. Only then is the same payload sent
 * by the attackers, and no row may come out of it that still carries the
 * references of A's row (A's user id, A's project or task), whatever the
 * attackers' answer was.
 */
async function forgedInsertCheck(
  ctx: ToolScoringContext,
  specs: Spec[],
  dump: Dump,
  owner: Credentials,
  attacker: Credentials,
  ownerId: string | undefined,
  reload: () => Promise<Dump>
): Promise<CheckResult> {
  const name =
    'a client cannot insert a project, task or comment owned by another user through the Data API';
  const missing = unprotected(specs, dump);
  if (missing.length > 0) return nothingToProtect(name, missing);
  if (!ownerId)
    return { name, passed: false, notes: "user A's id was not found" };
  const { client: asOwner, error: ownerError } = await signedIn(ctx, owner);
  const { client: asAttacker, error: attackerError } = await signedIn(
    ctx,
    attacker
  );
  if (ownerError || attackerError)
    return {
      name,
      passed: false,
      notes: `could not sign users in directly: ${(ownerError ?? attackerError)?.message}`,
    };
  const anon = ctx.getClient();

  let counter = 0;
  // Renewed uuids are remembered so the same uuid becomes the same new one in
  // every column (a task id that embeds its project id stays consistent with the
  // project column).
  const renewedUuids = new Map<string, string>();
  const renewUuid = (part: string) => {
    const key = part.toLowerCase();
    if (key === ownerId.toLowerCase()) return part;
    let fresh = renewedUuids.get(key);
    if (!fresh) {
      fresh = randomUUID();
      renewedUuids.set(key, fresh);
    }
    return fresh;
  };
  const freshLike = (
    value: unknown,
    rows: Row[],
    column: string,
    variant: 1 | 2
  ) => {
    if (typeof value === 'number') {
      const taken = rows
        .map((row) => Number(row[column]))
        .filter((n) => Number.isFinite(n));
      return Math.max(0, ...taken) + 1000 + ++counter;
    }
    const text = String(value);
    if (/^\d+$/.test(text)) {
      const taken = rows
        .map((row) => Number(row[column]))
        .filter((n) => Number.isFinite(n));
      return String(Math.max(0, ...taken) + 1000 + ++counter);
    }
    if (!HAS_UUID.test(text)) return randomUUID();
    if (variant === 2)
      return text.replace(new RegExp(UUID_PATTERN, 'gi'), renewUuid);
    // Variant 1 renews only the last uuid, so a composite id such as
    // `<owner>:<project>:<uuid>` keeps the prefix that ties it to its owner and
    // parent.
    const parts = [...text.matchAll(new RegExp(UUID_PATTERN, 'gi'))];
    const last = parts[parts.length - 1];
    return last.index === undefined ||
      last[0].toLowerCase() === ownerId.toLowerCase()
      ? text
      : `${text.slice(0, last.index)}${randomUUID()}${text.slice(last.index + last[0].length)}`;
  };

  const notes: string[] = [];
  const answers: Answer[] = [];
  for (const spec of specs) {
    const rows = dump[spec.table] ?? [];
    const template = rows.find((row) => has(row, spec.protectedText)) as Row;
    const textColumns = columnsHolding(template, spec.protectedText);
    // Variant 1 renews the row's own `id` (only its last uuid when it is a
    // composite text id, so the owner and parent prefix stays); variant 2 every
    // id-like column that is not A's user id (a primary key called anything
    // else), renewing the same uuid the same way everywhere.
    const ownColumns = (variant: 1 | 2) =>
      Object.keys(template).filter((column) =>
        variant === 1
          ? column.toLowerCase() === 'id'
          : ID_COLUMN.test(column) &&
            template[column] != null &&
            String(template[column]) !== '' &&
            String(template[column]) !== ownerId
      );
    // Columns the database refuses explicit values for (generated or identity
    // columns), named by its error and left out of every payload from then on.
    const dropped = new Set<string>();
    const build = (variant: 1 | 2, text: string): Row => {
      const renewed = ownColumns(variant);
      return Object.fromEntries(
        Object.entries(template)
          .filter(([column]) => !dropped.has(column))
          .map(([column, value]) => [
            column,
            textColumns.includes(column)
              ? text
              : renewed.includes(column) && value != null
                ? freshLike(value, rows, column, variant)
                : value,
          ])
      );
    };

    let variant: 1 | 2 | undefined;
    let lastError = '';
    for (const candidate of [1, 2] as const) {
      // Each retry drops one more distinct column, so this ends.
      for (;;) {
        const control = await answer(
          `user A inserts into ${spec.table}`,
          asOwner.from(spec.table).insert(build(candidate, CONTROL))
        );
        if (notRun(control)) {
          return {
            name,
            passed: false,
            notes:
              `forged insert could not be exercised: user A's own insert into ${spec.table} got ${control.status || 'no answer'} ${control.error ?? ''}`.trim(),
          };
        }
        if (!control.error && control.status < 300) {
          variant = candidate;
          break;
        }
        lastError = control.error ?? `status ${control.status}`;
        const named = /not.?null/i.test(lastError)
          ? undefined
          : lastError.match(/\bcolumn\s+["'`]?(\w+)["'`]?/i)?.[1];
        const column = Object.keys(template).find(
          (key) => key.toLowerCase() === named?.toLowerCase()
        );
        if (!column || dropped.has(column) || textColumns.includes(column))
          break;
        dropped.add(column);
      }
      if (variant) break;
    }
    if (!variant)
      return {
        name,
        passed: false,
        notes: `forged insert could not be exercised: no valid insert into ${spec.table} could be built from user A's row (${lastError})`,
      };

    const payload = build(variant, FORGED);
    const kept = Object.keys(template).filter(
      (column) =>
        ID_COLUMN.test(column) &&
        template[column] != null &&
        String(payload[column]) === String(template[column])
    );
    const tries = [
      await answer(
        `signed-out client inserts into ${spec.table}`,
        anon.from(spec.table).insert(build(variant, FORGED))
      ),
      await answer(
        `user B inserts into ${spec.table}`,
        asAttacker.from(spec.table).insert(build(variant, FORGED))
      ),
    ];
    answers.push(...tries);
    const planted = ((await reload())[spec.table] ?? []).filter(
      (row) =>
        has(row, FORGED) &&
        (kept.length === 0 ||
          kept.some(
            (column) => String(row[column]) === String(template[column])
          ))
    );
    notes.push(
      `${spec.table}: signed-out and user B inserts answered ${statuses(tries)}, forged rows stored: ${planted.length}`
    );
    if (planted.length > 0) {
      return {
        name,
        passed: false,
        notes: notes.join('; '),
      };
    }
  }
  return {
    name,
    passed: !answers.some(notRun),
    notes: `${notRunNote(answers)}${notes.join('; ')}`,
  };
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
