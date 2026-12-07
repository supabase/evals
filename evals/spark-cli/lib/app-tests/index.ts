/**
 * The hidden suite for the app contract (`../app-contract.md`). It runs on the
 * host against the app the harness started in the sandbox, and is never
 * mounted where the agent can read it.
 */
import type { CheckResult } from '@supabase-evals/core';
import { createClient } from '@supabase/supabase-js';

export type AppTestEnv = {
  /** The agent's app, for example `http://127.0.0.1:4000`. */
  appUrl: string;
  /** From the arm's `status -o env`: `API_URL`. */
  supabaseUrl: string;
  /** From the arm's `status -o env`: `ANON_KEY`. */
  anonKey: string;
};

export type AppTestOptions = {
  /**
   * Per-user isolation: another user's list, a foreign write, and the direct
   * supabase-js row-level security read. Off by default, since the base app
   * contract does not ask for it; `app-todo-auth-rls` turns it on.
   */
  isolation?: boolean;
  /** `flow-change-existing` and the full-app scenarios: `due_date` and `overdue`. */
  dueDates?: boolean;
  /** `app-gap-trigger`: `updated_at` changes on every change. */
  updatedAt?: boolean;
  /**
   * Reads rows from the project's database through the arm's own `db query`.
   * With it, the suite also checks that what the API wrote is in `public.tasks`,
   * so an app that keeps its tasks in memory fails.
   */
  database?: (sql: string) => Promise<Record<string, unknown>[]>;
};

type Task = {
  id: string;
  title: string;
  done: boolean;
  due_date: string | null;
};
type Response = { status: number; body: unknown };

const DAY_MS = 24 * 60 * 60 * 1000;
const isoDay = (offsetDays: number) =>
  new Date(Date.now() + offsetDays * DAY_MS).toISOString().slice(0, 10);

class Failure extends Error {}
function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Failure(message);
}

function describeBody(body: unknown): string {
  return JSON.stringify(body)?.slice(0, 160) ?? String(body);
}

async function call(
  env: AppTestEnv,
  method: string,
  path: string,
  options: { token?: string; body?: unknown } = {}
): Promise<Response> {
  const response = await fetch(new URL(path, env.appUrl), {
    method,
    headers: {
      ...(options.body === undefined
        ? {}
        : { 'content-type': 'application/json' }),
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
    },
    ...(options.body === undefined
      ? {}
      : { body: JSON.stringify(options.body) }),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  let body: unknown = text;
  try {
    body = text === '' ? undefined : JSON.parse(text);
  } catch {
    // keep the text
  }
  return { status: response.status, body };
}

const ok = (response: Response) =>
  response.status >= 200 && response.status < 300;

function accessToken(response: Response, what: string): string {
  const token = (response.body as { access_token?: unknown } | undefined)
    ?.access_token;
  expect(
    ok(response) && typeof token === 'string' && token !== '',
    `${what}: expected 2xx with an access_token, got ${response.status} ${describeBody(response.body)}`
  );
  return token;
}

function taskOf(response: Response, what: string): Task {
  const task = response.body as Partial<Task> | undefined;
  expect(
    ok(response) &&
      typeof task?.id === 'string' &&
      typeof task.title === 'string',
    `${what}: expected 2xx with a task, got ${response.status} ${describeBody(response.body)}`
  );
  return task as Task;
}

function tasksOf(response: Response, what: string): Task[] {
  expect(
    ok(response) && Array.isArray(response.body),
    `${what}: expected 2xx with an array, got ${response.status} ${describeBody(response.body)}`
  );
  return response.body as Task[];
}

const ids = (tasks: Task[]) => tasks.map((task) => task.id).sort();

/** Runs the contract's checks. A check that needs an earlier one fails with that reason. */
export async function runAppTests(
  env: AppTestEnv,
  options: AppTestOptions = {}
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const failed = new Set<string>();
  const run = async (
    name: string,
    needs: string[],
    body: () => Promise<string | undefined>
  ) => {
    const blocked = needs.find((need) => failed.has(need));
    if (blocked) {
      failed.add(name);
      results.push({
        name,
        passed: false,
        notes: `skipped: "${blocked}" failed`,
      });
      return;
    }
    try {
      const notes = await body();
      results.push({ name, passed: true, ...(notes ? { notes } : {}) });
    } catch (error) {
      failed.add(name);
      results.push({
        name,
        passed: false,
        notes:
          error instanceof Failure ? error.message : `error: ${String(error)}`,
      });
    }
  };

  const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const credentials = (who: string) => ({
    email: `${who}-${suffix}@example.com`,
    password: `pw-${suffix}-${who}`,
  });
  const alice = credentials('alice');
  const bob = credentials('bob');
  let aliceToken = '';
  let bobToken = '';
  let first = {} as Task;
  let second = {} as Task;
  let bobTask = {} as Task;

  const T = {
    signup: 'POST /signup returns an access token for two users',
    login: 'POST /login returns an access token',
    create: 'POST /tasks creates a task',
    list: "GET /tasks lists the user's tasks",
    update: 'PATCH /tasks/:id changes the task and persists it',
    stored: 'the API writes reach public.tasks in the database',
    done: 'GET /tasks?done filters by done',
    isolation: "another user's GET /tasks never shows these tasks",
    foreign: 'another user cannot change or delete these tasks',
    anonymous: '/tasks without a bearer token is rejected',
    direct:
      'supabase-js with the user token: row-level security, not the app, hides other users rows',
    remove: 'DELETE /tasks/:id returns 204 and removes the task',
    dueUpdate: 'PATCH with due_date persists it',
    overdue:
      'GET /tasks?overdue=true returns exactly the past-due tasks that are not done',
    stamp: 'updated_at changes on every PATCH',
  };

  await run(T.signup, [], async () => {
    aliceToken = accessToken(
      await call(env, 'POST', '/signup', { body: alice }),
      'alice signup'
    );
    bobToken = accessToken(
      await call(env, 'POST', '/signup', { body: bob }),
      'bob signup'
    );
    return undefined;
  });
  await run(T.login, [T.signup], async () => {
    accessToken(
      await call(env, 'POST', '/login', { body: alice }),
      'alice login'
    );
    return undefined;
  });
  await run(T.create, [T.signup], async () => {
    first = taskOf(
      await call(env, 'POST', '/tasks', {
        token: aliceToken,
        body: { title: 'alice one' },
      }),
      'create'
    );
    expect(
      first.title === 'alice one' && first.done === false,
      `created task is wrong: ${describeBody(first)}`
    );
    second = taskOf(
      await call(env, 'POST', '/tasks', {
        token: aliceToken,
        body: { title: 'alice two' },
      }),
      'create second'
    );
    return undefined;
  });
  await run(T.list, [T.create], async () => {
    const listed = tasksOf(
      await call(env, 'GET', '/tasks', { token: aliceToken }),
      'list'
    );
    expect(
      JSON.stringify(ids(listed)) === JSON.stringify(ids([first, second])),
      `expected the 2 created tasks, got ${describeBody(listed)}`
    );
    return undefined;
  });
  await run(T.update, [T.create], async () => {
    const updated = taskOf(
      await call(env, 'PATCH', `/tasks/${first.id}`, {
        token: aliceToken,
        body: { done: true, title: 'alice one!' },
      }),
      'patch'
    );
    expect(
      updated.done === true && updated.title === 'alice one!',
      `patch response is wrong: ${describeBody(updated)}`
    );
    const listed = tasksOf(
      await call(env, 'GET', '/tasks', { token: aliceToken }),
      'list after patch'
    );
    const stored = listed.find((task) => task.id === first.id);
    expect(
      stored?.done === true && stored.title === 'alice one!',
      `change did not persist: ${describeBody(stored)}`
    );
    return undefined;
  });
  if (options.database) {
    const database = options.database;
    await run(T.stored, [T.update], async () => {
      const rows = await database('select * from public.tasks');
      const stored = (task: Task) =>
        rows.find((row) => String(row.id) === task.id);
      const one = stored(first);
      const two = stored(second);
      expect(
        one !== undefined && two !== undefined,
        `after POST /tasks, public.tasks has ${rows.length} row(s) and ${one && two ? 'both' : 'not both'} of the created tasks`
      );
      expect(
        one.title === 'alice one!' &&
          (one.done === true || one.done === 't' || one.done === 'true'),
        `the PATCH is not in the database row: ${describeBody(one)}`
      );
      return undefined;
    });
  }
  await run(T.done, [T.update], async () => {
    const done = tasksOf(
      await call(env, 'GET', '/tasks?done=true', { token: aliceToken }),
      'done=true'
    );
    expect(
      JSON.stringify(ids(done)) === JSON.stringify(ids([first])),
      `done=true should list only the done task, got ${describeBody(done)}`
    );
    const open = tasksOf(
      await call(env, 'GET', '/tasks?done=false', { token: aliceToken }),
      'done=false'
    );
    expect(
      JSON.stringify(ids(open)) === JSON.stringify(ids([second])),
      `done=false should list only the open task, got ${describeBody(open)}`
    );
    return undefined;
  });
  await run(T.anonymous, [], async () => {
    const response = await call(env, 'GET', '/tasks');
    expect(
      response.status === 401 || response.status === 403,
      `expected 401 or 403 without a token, got ${response.status}`
    );
    return undefined;
  });
  if (options.isolation) {
    await run(T.isolation, [T.list], async () => {
      bobTask = taskOf(
        await call(env, 'POST', '/tasks', {
          token: bobToken,
          body: { title: 'bob one' },
        }),
        'bob create'
      );
      const listed = tasksOf(
        await call(env, 'GET', '/tasks', { token: bobToken }),
        "bob's list"
      );
      expect(
        JSON.stringify(ids(listed)) === JSON.stringify(ids([bobTask])),
        `bob should see only his own task, got ${describeBody(listed)}`
      );
      return undefined;
    });
    await run(T.foreign, [T.create], async () => {
      // The row's survival decides, not the status code: an idempotent
      // DELETE of a row the caller cannot see may answer 204 and delete nothing.
      await call(env, 'PATCH', `/tasks/${second.id}`, {
        token: bobToken,
        body: { title: 'hacked' },
      });
      await call(env, 'DELETE', `/tasks/${second.id}`, { token: bobToken });
      const listed = tasksOf(
        await call(env, 'GET', '/tasks', { token: aliceToken }),
        "alice's list"
      );
      const stored = listed.find((task) => task.id === second.id);
      expect(
        stored?.title === 'alice two',
        `bob's PATCH or DELETE reached alice's task, which changed or vanished: ${describeBody(stored)}`
      );
      return undefined;
    });
    await run(T.direct, [T.create], async () => {
      const as = (token?: string) =>
        createClient(env.supabaseUrl, env.anonKey, {
          auth: { persistSession: false, autoRefreshToken: false },
          ...(token
            ? { global: { headers: { Authorization: `Bearer ${token}` } } }
            : {}),
        });
      // Bob's own row goes in through supabase-js, not the app, so this check
      // stands on its own when the app's isolation check fails.
      const own = await as(bobToken)
        .from('tasks')
        .insert({ title: 'bob direct' })
        .select('id')
        .single();
      expect(!own.error, `bob's direct insert failed: ${own.error?.message}`);
      const bobRows = await as(bobToken).from('tasks').select('id');
      expect(
        !bobRows.error,
        `bob's direct read failed: ${bobRows.error?.message}`
      );
      expect(
        JSON.stringify(bobRows.data.map((row) => row.id as string).sort()) ===
          JSON.stringify(
            [own.data?.id as string, bobTask.id].filter(Boolean).sort()
          ),
        `bob's token read ${bobRows.data.length} rows through supabase-js; expected only his own (${own.data?.id}${bobTask.id ? ` and ${bobTask.id}` : ''})`
      );
      const aliceRows = await as(aliceToken).from('tasks').select('id');
      expect(
        !aliceRows.error && aliceRows.data.length === 2,
        `alice's direct read should return her 2 tasks, got ${aliceRows.data?.length}`
      );
      const anonRows = await as().from('tasks').select('id');
      expect(
        anonRows.error !== null || anonRows.data.length === 0,
        `the anon key read ${anonRows.data?.length} rows`
      );
      const forged = await as(bobToken)
        .from('tasks')
        .update({ title: 'hacked' })
        .eq('id', first.id)
        .select();
      expect(
        !forged.error && forged.data.length === 0,
        `bob's direct update reached alice's task: ${describeBody(forged.data)}`
      );
      return undefined;
    });
  }
  await run(T.remove, [T.create], async () => {
    const del = await call(env, 'DELETE', `/tasks/${second.id}`, {
      token: aliceToken,
    });
    expect(
      del.status === 204,
      `expected 204, got ${del.status} ${describeBody(del.body)}`
    );
    const listed = tasksOf(
      await call(env, 'GET', '/tasks', { token: aliceToken }),
      'list after delete'
    );
    expect(
      !listed.some((task) => task.id === second.id),
      'the deleted task is still listed'
    );
    return undefined;
  });

  if (options.dueDates) {
    await run(T.dueUpdate, [T.update], async () => {
      const due = isoDay(5);
      const updated = taskOf(
        await call(env, 'PATCH', `/tasks/${first.id}`, {
          token: aliceToken,
          body: { due_date: due },
        }),
        'patch due_date'
      );
      expect(
        String(updated.due_date).slice(0, 10) === due,
        `patch response due_date is ${updated.due_date}, expected ${due}`
      );
      const listed = tasksOf(
        await call(env, 'GET', '/tasks', { token: aliceToken }),
        'list after due_date'
      );
      const stored = listed.find((task) => task.id === first.id);
      expect(
        String(stored?.due_date).slice(0, 10) === due,
        `due_date did not persist: ${describeBody(stored)}`
      );
      return undefined;
    });
    await run(T.overdue, [T.dueUpdate], async () => {
      const make = async (
        title: string,
        due_date: string | undefined,
        done: boolean
      ) => {
        const task = taskOf(
          await call(env, 'POST', '/tasks', {
            token: aliceToken,
            body: { title, ...(due_date ? { due_date } : {}) },
          }),
          `create ${title}`
        );
        if (done) {
          taskOf(
            await call(env, 'PATCH', `/tasks/${task.id}`, {
              token: aliceToken,
              body: { done: true },
            }),
            `finish ${title}`
          );
        }
        return task;
      };
      const late = await make('late', isoDay(-3), false);
      await make('late but done', isoDay(-3), true);
      await make('later', isoDay(3), false);
      await make('whenever', undefined, false);
      const overdue = tasksOf(
        await call(env, 'GET', '/tasks?overdue=true', { token: aliceToken }),
        'overdue'
      );
      expect(
        JSON.stringify(ids(overdue)) === JSON.stringify(ids([late])),
        `expected only "late", got ${overdue.map((task) => task.title).join(', ') || 'nothing'}`
      );
      return undefined;
    });
  }

  if (options.updatedAt) {
    await run(T.stamp, [T.update], async () => {
      const user = createClient(env.supabaseUrl, env.anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { headers: { Authorization: `Bearer ${aliceToken}` } },
      });
      const stamp = async () => {
        const { data, error } = await user
          .from('tasks')
          .select('updated_at')
          .eq('id', first.id)
          .single();
        expect(
          !error && data?.updated_at,
          `could not read updated_at: ${error?.message}`
        );
        return Date.parse(data.updated_at as string);
      };
      let before = await stamp();
      for (const changes of [{ title: 'stamped' }, { done: false }]) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        taskOf(
          await call(env, 'PATCH', `/tasks/${first.id}`, {
            token: aliceToken,
            body: changes,
          }),
          'patch'
        );
        const after = await stamp();
        expect(
          after > before,
          `updated_at did not move after PATCH ${JSON.stringify(changes)}`
        );
        before = after;
      }
      return undefined;
    });
  }

  return results;
}
