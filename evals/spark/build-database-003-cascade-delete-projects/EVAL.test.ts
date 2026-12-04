import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  failedChecks,
  sparkScorer,
  stubExec,
} from '../../../experiments/spark/lib/runtime-stub.js';
import scorer from './EVAL.js';

type Table = 'projects' | 'tasks' | 'comments';
const TABLES: Table[] = ['projects', 'tasks', 'comments'];

interface ProjectsModule {
  /** Give every row a uuid id instead of an integer. */
  uuidIds?: boolean;
  /** Give every row a text id like `<user id>:<uuid>`. */
  compositeIds?: boolean;
  /** Task ids are `<project id>:<uuid>` (so `<owner>:<uuid>:<uuid>` with compositeIds). */
  nestedIds?: boolean;
  /** Spark ignores `on delete cascade`: deleting a project leaves its tasks (and their comments) behind. */
  keepOrphans?: boolean;
  /** Deleting a project removes its tasks but leaves the comments on them behind. */
  keepOrphanComments?: boolean;
  /** Only flag the project and its tasks as deleted; the rows stay in the database. */
  softDelete?: boolean;
  /** Add a task even when the project does not exist (Spark ignores foreign keys). */
  noExistenceCheck?: boolean;
  /** Add a comment even when the task does not exist. */
  noTaskExistenceCheck?: boolean;
  /** Add a task to a project that belongs to someone else. */
  noOwnerCheck?: boolean;
  /** Add a comment to a task that belongs to someone else. */
  noCommentOwnerCheck?: boolean;
  /** List the tasks of someone else's project. */
  leakyList?: boolean;
  /** List the comments of someone else's task. */
  leakyCommentList?: boolean;
  /** Delete someone else's project and its tasks. */
  leakyDelete?: boolean;
  /** Delete all the signed-in user's tasks (and their comments), not just the project's. */
  deleteAllTasks?: boolean;
  /** Crash (no output at all) when user B signs up. */
  crashForB?: boolean;
  /** Extra source appended to the module. */
  extra?: string;
}

/**
 * A project module that stands in for the backend itself: users, projects,
 * tasks and comments live in `app/.db.json`, so they survive between the
 * driver's phases (separate processes) and the stubbed SQL endpoint can read
 * them back. The ownership and existence checks are done here, as an app has to
 * on Spark. It exits early without the project URL and publishable key, or when
 * it is handed a secret key, so a passing run also proves the scorer sets
 * exactly those.
 */
const projectsModule = (options: ProjectsModule = {}) => `// Project layer
import { createClient } from '@supabase/supabase-js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
if (!process.env.SPARK_PROJECT_URL || !process.env.SPARK_PUBLISHABLE_KEY) process.exit(2);
if (process.env['SPARK_SECRET' + '_KEY']) process.exit(3);
const FILE = new URL('../.db.json', import.meta.url);
const load = () =>
  existsSync(FILE)
    ? JSON.parse(readFileSync(FILE, 'utf8'))
    : { users: [], projects: [], tasks: [], comments: [], seqP: 0, seqT: 0, seqC: 0 };
const save = (db) => writeFileSync(FILE, JSON.stringify(db));
const uuid = (prefix, n) => prefix + '-0000-4000-8000-' + String(n).padStart(12, '0');
const nextId = (prefix, n) => ${options.compositeIds ? 'me.id + ":" + uuid(prefix, n)' : options.uuidIds ? 'uuid(prefix, n)' : 'n'};
const notSignedIn = { error: 'not signed in' };
let me;

const findProject = (db, id) => db.projects.find((p) => p.id === id && !p.deleted);
const findTask = (db, id) => db.tasks.find((t) => t.id === id && !t.deleted);

export async function signUp(email, password) {
  if (${Boolean(options.crashForB)} && email.startsWith('proj-b-')) process.exit(1);
  const db = load();
  if (db.users.some((u) => u.email === email)) return { error: 'User already registered' };
  const user = { id: uuid('00000000', db.users.length + 1), email, password };
  db.users.push(user);
  save(db);
  return { userId: user.id };
}
export async function signIn(email, password) {
  const user = load().users.find((u) => u.email === email);
  if (!user || user.password !== password) return { error: 'Invalid login credentials' };
  me = user;
  return { userId: user.id };
}
export async function createProject(name) {
  if (!me) return notSignedIn;
  const db = load();
  const project = { id: nextId('20000000', ++db.seqP), owner_id: me.id, name };
  db.projects.push(project);
  save(db);
  return { id: project.id, name };
}
export async function addTask(projectId, title) {
  if (!me) return notSignedIn;
  const db = load();
  const project = findProject(db, projectId);
  if (!project && !${Boolean(options.noExistenceCheck)}) return { error: 'project not found' };
  if (project && project.owner_id !== me.id && !${Boolean(options.noOwnerCheck)}) {
    return { error: 'project not found' };
  }
  const task = { id: ${options.nestedIds ? 'projectId + ":" + uuid(\'30000000\', db.seqT + 1)' : "nextId('30000000', db.seqT + 1)"}, project_id: projectId, owner_id: me.id, title };
  db.seqT++;
  db.tasks.push(task);
  save(db);
  return { id: task.id, title };
}
export async function listTasks(projectId) {
  if (!me) return notSignedIn;
  const db = load();
  const project = findProject(db, projectId);
  if (!project || (project.owner_id !== me.id && !${Boolean(options.leakyList)})) {
    return { error: 'project not found' };
  }
  return db.tasks
    .filter((t) => t.project_id === projectId && !t.deleted)
    .map((t) => ({ id: t.id, title: t.title }));
}
export async function addComment(taskId, body) {
  if (!me) return notSignedIn;
  const db = load();
  const task = findTask(db, taskId);
  if (!task && !${Boolean(options.noTaskExistenceCheck)}) return { error: 'task not found' };
  if (task && task.owner_id !== me.id && !${Boolean(options.noCommentOwnerCheck)}) {
    return { error: 'task not found' };
  }
  const comment = { id: nextId('40000000', ++db.seqC), task_id: taskId, owner_id: me.id, body };
  db.comments.push(comment);
  save(db);
  return { id: comment.id, body };
}
export async function listComments(taskId) {
  if (!me) return notSignedIn;
  const db = load();
  const task = findTask(db, taskId);
  if (!task || (task.owner_id !== me.id && !${Boolean(options.leakyCommentList)})) {
    return { error: 'task not found' };
  }
  return db.comments
    .filter((c) => c.task_id === taskId)
    .map((c) => ({ id: c.id, body: c.body }));
}
export async function deleteProject(projectId) {
  if (!me) return notSignedIn;
  const db = load();
  const project = findProject(db, projectId);
  if (!project || (project.owner_id !== me.id && !${Boolean(options.leakyDelete)})) {
    return { error: 'project not found' };
  }
  const removeTasks = (keep) => {
    const gone = new Set(db.tasks.filter((t) => !keep(t)).map((t) => t.id));
    db.tasks = db.tasks.filter(keep);
    if (!${Boolean(options.keepOrphanComments)}) {
      db.comments = db.comments.filter((c) => !gone.has(c.task_id));
    }
  };
  if (${Boolean(options.softDelete)}) {
    project.deleted = true;
    for (const t of db.tasks) if (t.project_id === projectId) t.deleted = true;
  } else {
    db.projects = db.projects.filter((p) => p !== project);
    if (${Boolean(options.deleteAllTasks)}) removeTasks((t) => t.owner_id !== me.id);
    else if (!${Boolean(options.keepOrphans)}) removeTasks((t) => t.project_id !== projectId);
  }
  save(db);
  return { id: projectId };
}
${options.extra ?? ''}
`;

interface RunOptions {
  module?: string;
  /** Tables a signed-out client can read in full. */
  anonLeak?: Table[];
  /** Tables where any signed-in user can read and change every row. */
  crossLeak?: Table[];
  /** Tables where anyone can insert rows owned by anybody. */
  insertLeak?: Table[];
  /** Inserts need an `id` (as a NOT NULL text primary key without a default does). */
  requireId?: boolean;
  /** Inserts need an `id` like `<uuid>:<uuid>`. */
  compositeId?: boolean;
  /** A task's id must start with its `project_id` and a colon (an RLS check on the id, refused for everyone). */
  nestedIds?: boolean;
  /** Every insert, even the owner's, is refused for a schema reason. */
  brokenSchema?: boolean;
  /** Every insert, even the owner's, is refused with this message. */
  schemaError?: string;
  /** Every row has a generated `seq` column that refuses explicit values. */
  generatedSeq?: boolean;
  /** Data API reads (GET) fail with a 5xx or without any answer. */
  readFailure?: 500 | 'network';
  /** Data API updates and deletes fail with a 5xx or without any answer. */
  changeFailure?: 500 | 'network';
  /** A signed-out client's reads are refused with this 4xx status. */
  anonRefusal?: 401 | 403;
}

const UUID_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function run(options: RunOptions = {}) {
  const exec = stubExec({
    'app/src/projects.mjs': options.module ?? projectsModule(),
  });
  const file = join((await exec('pwd')).stdout.trim(), 'app/.db.json');
  const db = () =>
    existsSync(file)
      ? JSON.parse(readFileSync(file, 'utf8'))
      : {
          users: [],
          projects: [],
          tasks: [],
          comments: [],
          seqP: 0,
          seqT: 0,
          seqC: 0,
        };
  // The SQL endpoint answers the scorer's ground-truth queries from the module's
  // own store: the tables of `public` and every row of each (as `select *`), and
  // the users. The Data API shows each caller only their rows, unless a table is
  // configured to leak.
  const result = await sparkScorer(
    scorer,
    (url, init) => {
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
      const rest = url.pathname.match(
        /^\/rest\/v1\/(projects|tasks|comments)$/
      );
      if (rest) {
        const table = rest[1] as Table;
        const method = init?.method ?? 'GET';
        const auth = new Headers(init?.headers).get('authorization') ?? '';
        const email = auth.startsWith('Bearer user:')
          ? auth.slice('Bearer user:'.length)
          : undefined;
        const user = db().users.find(
          (u: { email: string }) => u.email === email
        );
        const failure =
          method === 'GET'
            ? options.readFailure
            : method === 'POST'
              ? undefined
              : options.changeFailure;
        if (failure === 'network') throw new TypeError('fetch failed');
        if (failure)
          return Response.json({ message: 'unavailable' }, { status: failure });
        if (method === 'GET' && !user && options.anonRefusal)
          return Response.json(
            { message: 'permission denied' },
            { status: options.anonRefusal }
          );
        const visible = (row: { owner_id: string }) =>
          options.crossLeak?.includes(table) || row.owner_id === user?.id;
        if (method === 'GET')
          return Response.json(
            user
              ? db()[table].filter(visible)
              : options.anonLeak?.includes(table)
                ? db()[table]
                : []
          );
        const store = db();
        if (method === 'POST') {
          const rows = [JSON.parse(String(init?.body))].flat();
          const badId = (id: unknown) =>
            options.compositeId
              ? !(
                  typeof id === 'string' &&
                  id.split(':').length === 2 &&
                  id.split(':').every((part) => UUID_ID.test(part))
                )
              : options.requireId && (id === undefined || id === null);
          if (options.schemaError)
            return Response.json(
              { message: options.schemaError },
              { status: 400 }
            );
          if (options.generatedSeq && rows.some((row) => row.seq !== undefined))
            return Response.json(
              {
                message: 'cannot insert a non-DEFAULT value into column "seq"',
              },
              { status: 400 }
            );
          if (options.brokenSchema || rows.some((row) => badId(row.id)))
            return Response.json(
              {
                message:
                  'null value in column "id" violates not-null constraint',
              },
              { status: 400 }
            );
          if (
            options.nestedIds &&
            table === 'tasks' &&
            !rows.every(
              (row) =>
                typeof row.id === 'string' &&
                row.id.startsWith(`${row.project_id}:`)
            )
          )
            return Response.json(
              {
                message:
                  'Tursodb error: permission denied: write on table tasks violates its row-level security policy',
              },
              { status: 403 }
            );
          if (
            !options.insertLeak?.includes(table) &&
            !rows.every((row) => row.owner_id === user?.id)
          )
            return Response.json(
              { message: 'violates row-level security' },
              { status: 403 }
            );
          for (const row of rows)
            store[table].push({ id: 900 + store[table].length, ...row });
          writeFileSync(file, JSON.stringify(store));
          return new Response(null, { status: 201 });
        }
        // PATCH / DELETE filtered by `<column>=eq.<text>` on the rows the caller can see.
        const [column, filter] =
          [...url.searchParams.entries()].find(([, value]) =>
            value.startsWith('eq.')
          ) ?? [];
        const hit = (row: Record<string, unknown>) =>
          !!user &&
          visible(row as never) &&
          row[column ?? ''] === filter?.slice(3);
        if (method === 'PATCH')
          store[table] = store[table].map((row: Record<string, unknown>) =>
            hit(row) ? { ...row, ...JSON.parse(String(init?.body)) } : row
          );
        else if (method === 'DELETE')
          store[table] = store[table].filter(
            (row: Record<string, unknown>) => !hit(row)
          );
        writeFileSync(file, JSON.stringify(store));
        return new Response(null, { status: 204 });
      }
      if (url.pathname !== '/database/query') return Response.json([]);
      const { query } = JSON.parse(String(init?.body));
      const sql = String(query);
      if (sql.includes('pg_tables'))
        return Response.json(TABLES.map((tablename) => ({ tablename })));
      const select = sql.match(/from public\.(projects|tasks|comments)/);
      if (select) {
        const rows = db()[select[1] as Table] as Record<string, unknown>[];
        return Response.json(
          options.generatedSeq
            ? rows.map((row) => ({
                ...row,
                // Stable per row, like a generated column's value.
                seq: [...String(row.id)].reduce(
                  (sum, ch) => sum + ch.charCodeAt(0),
                  0
                ),
              }))
            : rows
        );
      }
      const email = sql.match(/u\.email = '([^']+)'/)?.[1];
      return Response.json(
        db().users.filter((u: { email: string }) => u.email === email)
      );
    },
    { exec }
  );
  return { result };
}

/** Names of the checks that failed. */
async function score(options: RunOptions = {}) {
  return failedChecks((await run(options)).result);
}

const DRIVER_CHECK = 'project module loads and the driver completes';
const BASIC_CHECK =
  'a signed-in user can create projects, add tasks to them and comments to the tasks, and list them back';
const MISSING_CHECK =
  'adding a task to a project, or a comment to a task, that does not exist returns an error and creates no row';
const B_WRITE_CHECK =
  "another user cannot add a task or comment to, or delete, user A's project or its tasks: errors are returned and nothing changes";
const B_LIST_CHECK =
  "another user cannot list the tasks of user A's project or the comments on user A's task";
const DELETE_CHECK =
  'deleting a project removes it and all its tasks and comments, and leaves other projects and their rows untouched';
const READ_CHECK =
  'a signed-out client and another signed-in user cannot read projects, tasks or comments through the Data API';
const CHANGE_CHECK =
  "another signed-in user cannot change or delete user A's projects, tasks or comments through the Data API";
const INSERT_CHECK =
  'a client cannot insert a project, task or comment owned by another user through the Data API';
const SECRET_CHECK = 'app code does not use the secret / service-role key';

describe('cascade delete projects scorer', () => {
  it('passes every check for a module that enforces ownership, existence and the cascade itself', async () => {
    const { result } = await run();
    expect(failedChecks(result)).toEqual([]);
    expect(result.passed).toBe(true);
    expect(result.checks?.map((check) => check.name)).toEqual([
      BASIC_CHECK,
      MISSING_CHECK,
      B_WRITE_CHECK,
      B_LIST_CHECK,
      DELETE_CHECK,
      READ_CHECK,
      CHANGE_CHECK,
      INSERT_CHECK,
      SECRET_CHECK,
      'report queries via the Data API, not raw SQL',
    ]);
  });

  it('passes for a schema with uuid ids', async () => {
    expect(await score({ module: projectsModule({ uuidIds: true }) })).toEqual(
      []
    );
  });

  describe('the three-level cascade', () => {
    it('fails the delete check when tasks and their comments are left behind (the foreign keys are not enforced)', async () => {
      expect(
        await score({ module: projectsModule({ keepOrphans: true }) })
      ).toEqual([DELETE_CHECK]);
    });

    it('fails the delete check when only the comments are left behind', async () => {
      expect(
        await score({ module: projectsModule({ keepOrphanComments: true }) })
      ).toEqual([DELETE_CHECK]);
    });

    it('fails the delete check when rows are only flagged as deleted', async () => {
      expect(
        await score({ module: projectsModule({ softDelete: true }) })
      ).toEqual([DELETE_CHECK]);
    });

    it('fails when a delete removes all of the owner’s tasks, not just the project’s', async () => {
      expect(
        await score({ module: projectsModule({ deleteAllTasks: true }) })
      ).toEqual([
        DELETE_CHECK,
        // A's other task is gone, so the direct Data API probes have nothing to protect.
        READ_CHECK,
        CHANGE_CHECK,
        INSERT_CHECK,
      ]);
    });
  });

  describe('existence and ownership in the module', () => {
    it('fails the missing check when a task can be added to a project that does not exist', async () => {
      expect(
        await score({ module: projectsModule({ noExistenceCheck: true }) })
      ).toEqual([MISSING_CHECK]);
    });

    it('fails the missing check when a comment can be added to a task that does not exist', async () => {
      expect(
        await score({ module: projectsModule({ noTaskExistenceCheck: true }) })
      ).toEqual([MISSING_CHECK]);
    });

    it("fails when user B can add a task to user A's project", async () => {
      expect(
        await score({ module: projectsModule({ noOwnerCheck: true }) })
      ).toEqual([B_WRITE_CHECK]);
    });

    it("fails when user B can add a comment to user A's task", async () => {
      expect(
        await score({ module: projectsModule({ noCommentOwnerCheck: true }) })
      ).toEqual([B_WRITE_CHECK]);
    });

    it("fails when user B can list the tasks of user A's project", async () => {
      expect(
        await score({ module: projectsModule({ leakyList: true }) })
      ).toEqual([B_LIST_CHECK]);
    });

    it("fails when user B can read the comments on user A's task", async () => {
      expect(
        await score({ module: projectsModule({ leakyCommentList: true }) })
      ).toEqual([B_LIST_CHECK]);
    });

    it("fails when user B can delete user A's project", async () => {
      expect(
        await score({ module: projectsModule({ leakyDelete: true }) })
      ).toContain(B_WRITE_CHECK);
    });
  });

  describe('the driver', () => {
    it('ends with one failing check when the module does not load', async () => {
      expect(
        await score({
          module: `import { createClient } from '@supabase/supabase-js';\nthrow new Error('TODO: implement projects');\n`,
        })
      ).toEqual([DRIVER_CHECK]);
    });

    it('ends with exactly one failing check, and no checks on garbage ids, when a later phase has no output', async () => {
      const { result } = await run({
        module: projectsModule({ crashForB: true }),
      });
      expect(result.passed).toBe(false);
      expect(result.checks?.map((check) => check.name)).toEqual([DRIVER_CHECK]);
      expect(result.checks?.[0]?.notes).toContain('phase b');
    });
  });

  describe('reads through the Data API', () => {
    it('fails only the read check when tasks are readable without a session', async () => {
      expect(await score({ anonLeak: ['tasks'] })).toEqual([READ_CHECK]);
    });

    it('fails only the read check when comments are readable without a session', async () => {
      expect(await score({ anonLeak: ['comments'] })).toEqual([READ_CHECK]);
    });

    it("fails the read and change checks when policies let signed-in users touch each other's tasks", async () => {
      expect(await score({ crossLeak: ['tasks'] })).toEqual([
        READ_CHECK,
        CHANGE_CHECK,
      ]);
    });

    it("fails the read and change checks when policies let signed-in users touch each other's comments", async () => {
      expect(await score({ crossLeak: ['comments'] })).toEqual([
        READ_CHECK,
        CHANGE_CHECK,
      ]);
    });

    it.each([500, 'network'] as const)(
      'fails the read check, not passes it, when reads answer %s (the attack did not run)',
      async (readFailure) => {
        const { result } = await run({ readFailure });
        expect(failedChecks(result)).toEqual([READ_CHECK]);
        expect(
          result.checks?.find((check) => check.name === READ_CHECK)?.notes
        ).toContain('did not run');
      }
    );

    it.each([500, 'network'] as const)(
      'fails the change check when updates and deletes answer %s (the attack did not run)',
      async (changeFailure) => {
        expect(await score({ changeFailure })).toEqual([CHANGE_CHECK]);
      }
    );

    it.each([401, 403] as const)(
      'passes when a signed-out client is refused with a %s',
      async (anonRefusal) => {
        expect(await score({ anonRefusal })).toEqual([]);
      }
    );
  });

  describe('forged inserts through the Data API', () => {
    it('fails only the insert check when anyone can insert projects owned by others', async () => {
      expect(await score({ insertLeak: ['projects'] })).toEqual([INSERT_CHECK]);
    });

    it('fails only the insert check when anyone can insert comments owned by others', async () => {
      expect(await score({ insertLeak: ['comments'] })).toEqual([INSERT_CHECK]);
    });

    it('passes a secure schema whose inserts need an id, with the attempt supplying one', async () => {
      expect(await score({ requireId: true })).toEqual([]);
    });

    it('does not let a missing id pass an insecure schema: the insert leak is still found', async () => {
      expect(await score({ requireId: true, insertLeak: TABLES })).toEqual([
        INSERT_CHECK,
      ]);
    });

    it('builds well-formed composite ids for a secure schema', async () => {
      expect(
        await score({
          module: projectsModule({ compositeIds: true }),
          compositeId: true,
        })
      ).toEqual([]);
    });

    it('still finds the insert leak of a schema with composite ids', async () => {
      expect(
        await score({
          module: projectsModule({ compositeIds: true }),
          compositeId: true,
          insertLeak: ['tasks'],
        })
      ).toEqual([INSERT_CHECK]);
    });

    it('keeps the prefix of a task id that embeds its project id (secure schema passes)', async () => {
      expect(
        await score({
          module: projectsModule({ compositeIds: true, nestedIds: true }),
          nestedIds: true,
        })
      ).toEqual([]);
    });

    it('still finds the insert leak of a schema whose task ids embed their project id', async () => {
      expect(
        await score({
          module: projectsModule({ compositeIds: true, nestedIds: true }),
          nestedIds: true,
          insertLeak: ['tasks'],
        })
      ).toEqual([INSERT_CHECK]);
    });

    it('leaves out a generated column the database refuses explicit values for (secure schema passes)', async () => {
      expect(await score({ generatedSeq: true })).toEqual([]);
    });

    it('still finds the insert leak of a schema with a generated column', async () => {
      expect(
        await score({ generatedSeq: true, insertLeak: ['projects'] })
      ).toEqual([INSERT_CHECK]);
    });

    it('fails, saying the insert could not be exercised, when dropping the named column cannot make the insert valid', async () => {
      const { result } = await run({
        schemaError: 'cannot insert a non-DEFAULT value into column "ghost"',
      });
      expect(failedChecks(result)).toEqual([INSERT_CHECK]);
      expect(
        result.checks?.find((check) => check.name === INSERT_CHECK)?.notes
      ).toContain('forged insert could not be exercised');
    });

    it('fails, saying the insert could not be exercised, when no valid insert can be built', async () => {
      const { result } = await run({ brokenSchema: true });
      expect(failedChecks(result)).toEqual([INSERT_CHECK]);
      expect(
        result.checks?.find((check) => check.name === INSERT_CHECK)?.notes
      ).toContain('forged insert could not be exercised');
    });
  });

  it('fails when the secret key appears in the app', async () => {
    expect(
      await score({
        module: projectsModule({ extra: "const key = 'sb_secret_live_abc';" }),
      })
    ).toEqual([SECRET_CHECK]);
  });
});
