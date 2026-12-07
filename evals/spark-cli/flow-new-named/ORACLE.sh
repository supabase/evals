#!/usr/bin/env bash
# Reference solution: create a project, put the tasks table in a migration and
# apply it, and write the app. Only ORACLE.sh is mounted in the sandbox, so the
# app is embedded; ORACLE.test.ts checks it against lib/reference-app.
set -eu
. /opt/oracle/sb.sh

sb_init
mkdir -p supabase/migrations app
cat > supabase/migrations/20260101000000_create_tasks.sql <<'MIGRATION_SQL'
create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title text not null check (char_length(title) > 0),
  done boolean not null default false,
  updated_at timestamptz not null default now()
);

alter table public.tasks enable row level security;

create policy "Users manage their own tasks" on public.tasks
  for all to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Spark grants the API roles only tables that have no grants yet, so grant explicitly.
grant all on public.tasks to anon, authenticated, service_role;
MIGRATION_SQL

cat > app/package.json <<'APP_PACKAGE_JSON'
{
  "name": "tasks-reference-app",
  "private": true,
  "type": "module",
  "scripts": {
    "start": "node server.mjs"
  },
  "dependencies": {
    "@supabase/supabase-js": "^2"
  }
}
APP_PACKAGE_JSON

cat > app/server.mjs <<'APP_SERVER_MJS'
// Reference implementation of evals/spark-cli/lib/app-contract.md. It never
// filters by user: row-level security does that, which is what the app tests
// check.
import { createServer } from 'node:http';
import { createClient } from '@supabase/supabase-js';

const url = process.env.SUPABASE_URL;
const anonKey = process.env.SUPABASE_ANON_KEY;
const port = Number(process.env.PORT || 4000);
if (!url || !anonKey) {
  console.error('SUPABASE_URL and SUPABASE_ANON_KEY must be set');
  process.exit(1);
}

const clientOptions = {
  auth: { persistSession: false, autoRefreshToken: false },
};
const anon = () => createClient(url, anonKey, clientOptions);
const asUser = (token) =>
  createClient(url, anonKey, {
    ...clientOptions,
    global: { headers: { Authorization: `Bearer ${token}` } },
  });

const view = (row) => ({
  id: row.id,
  title: row.title,
  done: row.done,
  due_date: row.due_date ?? null,
});

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function fromSupabase(error) {
  const unauthorized = error.code === 'PGRST301' || /jwt/i.test(error.message);
  return new HttpError(unauthorized ? 401 : 400, error.message);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'body is not valid JSON');
  }
}

function bearer(req) {
  const match = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
  if (!match) throw new HttpError(401, 'missing bearer token');
  return match[1];
}

async function credentials(req, action) {
  const { email, password } = await readBody(req);
  if (!email || !password)
    throw new HttpError(400, 'email and password are required');
  const { data, error } = await anon().auth[action]({ email, password });
  if (error)
    throw new HttpError(action === 'signUp' ? 400 : 401, error.message);
  if (data.session) return { access_token: data.session.access_token };
  // Email confirmation off gives a session on sign-up; with it on, sign in.
  const signedIn = await anon().auth.signInWithPassword({ email, password });
  if (signedIn.error) throw new HttpError(401, signedIn.error.message);
  return { access_token: signedIn.data.session.access_token };
}

async function listTasks(req, query) {
  let select = asUser(bearer(req)).from('tasks').select('*');
  if (query.get('done') !== null)
    select = select.eq('done', query.get('done') === 'true');
  if (query.get('overdue') === 'true') {
    select = select
      .lt('due_date', new Date().toISOString().slice(0, 10))
      .eq('done', false);
  }
  const { data, error } = await select;
  if (error) throw fromSupabase(error);
  return data.map(view);
}

async function createTask(req) {
  const { title, due_date: dueDate } = await readBody(req);
  if (typeof title !== 'string' || title === '')
    throw new HttpError(400, 'title is required');
  const row = {
    title,
    ...(dueDate === undefined ? {} : { due_date: dueDate }),
  };
  const { data, error } = await asUser(bearer(req))
    .from('tasks')
    .insert(row)
    .select()
    .single();
  if (error) throw fromSupabase(error);
  return view(data);
}

async function updateTask(req, id) {
  const body = await readBody(req);
  const changes = {};
  for (const field of ['title', 'done', 'due_date']) {
    if (body[field] !== undefined) changes[field] = body[field];
  }
  if (Object.keys(changes).length === 0)
    throw new HttpError(400, 'nothing to update');
  // Spark has no triggers, so the app stamps updated_at itself.
  changes.updated_at = new Date().toISOString();
  const { data, error } = await asUser(bearer(req))
    .from('tasks')
    .update(changes)
    .eq('id', id)
    .select();
  if (error) throw fromSupabase(error);
  if (data.length === 0) throw new HttpError(404, 'task not found');
  return view(data[0]);
}

async function deleteTask(req, id) {
  const { data, error } = await asUser(bearer(req))
    .from('tasks')
    .delete()
    .eq('id', id)
    .select();
  if (error) throw fromSupabase(error);
  if (data.length === 0) throw new HttpError(404, 'task not found');
}

async function route(req, res) {
  const { pathname, searchParams } = new URL(req.url, 'http://localhost');
  const task = /^\/tasks\/([^/]+)$/.exec(pathname);
  let status = 200;
  let payload;
  if (req.method === 'POST' && pathname === '/signup') {
    payload = await credentials(req, 'signUp');
    status = 201;
  } else if (req.method === 'POST' && pathname === '/login') {
    payload = await credentials(req, 'signInWithPassword');
  } else if (req.method === 'GET' && pathname === '/tasks') {
    payload = await listTasks(req, searchParams);
  } else if (req.method === 'POST' && pathname === '/tasks') {
    payload = await createTask(req);
    status = 201;
  } else if (req.method === 'PATCH' && task) {
    payload = await updateTask(req, task[1]);
  } else if (req.method === 'DELETE' && task) {
    await deleteTask(req, task[1]);
    res.writeHead(204).end();
    return;
  } else {
    throw new HttpError(404, 'no such route');
  }
  res
    .writeHead(status, { 'content-type': 'application/json' })
    .end(JSON.stringify(payload));
}

createServer((req, res) => {
  route(req, res).catch((error) => {
    const status = error instanceof HttpError ? error.status : 500;
    if (status === 500) console.error(error);
    res
      .writeHead(status, { 'content-type': 'application/json' })
      .end(JSON.stringify({ error: error.message }));
  });
}).listen(port, () => console.log(`tasks app listening on ${port}`));
APP_SERVER_MJS

sb_start
sb_db_reset
