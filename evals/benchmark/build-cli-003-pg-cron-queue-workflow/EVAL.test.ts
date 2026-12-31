import { PGlite } from '@electric-sql/pglite';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import scorer from './EVAL.js';

const db = new PGlite();
const secret = 'modern-secret';
const legacy = 'legacy-service-role';

beforeAll(async () => {
  await db.exec(`
    create schema cron;
    create view cron.job as select 'enqueue-tasks' as jobname,
      '* * * * *' as schedule, true as active, 'select 1' as command;
    create schema pgmq;
    create table pgmq.q_tasks (
      msg_id serial primary key, read_ct int default 0, vt timestamptz default now()
    );
    create function pgmq.send(text, jsonb) returns int language sql as $$
      insert into pgmq.q_tasks default values returning msg_id
    $$;
  `);
}, 30_000);
afterAll(() => db.close());
afterEach(() => {
  vi.unstubAllGlobals();
});

// The cron command creates row 1. Only the scorer's seed (row 2) changes.
const remove = 'delete from pgmq.q_tasks where msg_id = 2';
const read = 'update pgmq.q_tasks set read_ct = 1 where msg_id = 2';
const hide =
  "update pgmq.q_tasks set vt = now() + interval '1 minute' where msg_id = 2";

it.each([
  { name: 'accepts the modern key', first: 200, drains: true },
  { name: 'falls back after 401', first: 401, retry: 200, drains: true },
  {
    name: 'retries a previously read message that is still visible',
    first: 401,
    change: read,
    retry: 200,
    drains: true,
  },
  { name: 'stops after two rejections', first: 401, retry: 401 },
  { name: 'requires removal after retry', first: 401, retry: 200 },
  { name: 'seed removed', first: 401, change: remove },
  { name: 'seed hidden', first: 401, change: hide },
  { name: 'no legacy key', first: 401, key: null },
  { name: 'empty legacy key', first: 401, key: '' },
  { name: 'same key', first: 401, key: secret },
  { name: 'forbidden', first: 403 },
  { name: 'server error', first: 500 },
])('$name', async ({ first, retry, change, drains, key = legacy }) => {
  await db.exec('truncate pgmq.q_tasks restart identity');
  const attempts: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(url).toBe('http://localhost/functions/v1/process-tasks');
    const headers = new Headers(init.headers);
    const apiKey = headers.get('apikey') ?? '';
    expect(headers.get('authorization')).toBe(`Bearer ${apiKey}`);
    attempts.push(apiKey);
    const status = attempts.length === 1 ? first : retry;
    if (attempts.length === 1 && change) await db.exec(change);
    if (status === 200 && drains) await db.exec(remove);
    return new Response('{}', { status });
  });

  const API_URL = 'http://localhost';
  const stdout = JSON.stringify({
    API_URL,
    SECRET_KEY: secret,
    SERVICE_ROLE_KEY: key,
  });
  const result = await scorer({
    query: (sql) => db.query<Record<string, unknown>>(sql),
    exec: async (cmd) => {
      if (cmd !== 'supabase status -o json') {
        await db.exec('insert into pgmq.q_tasks default values');
      }
      return { ok: true, exitCode: 0, stdout, stderr: '' };
    },
    workspace: '',
    hostWorkspace: '',
    toolCalls: [],
    transcript: [],
    readFile: vi.fn(),
    fileExists: vi.fn(),
    folderExists: vi.fn(),
    getClient: vi.fn(),
    stackStatus: vi.fn(),
    environmentMarker: vi.fn(),
    judge: vi.fn(),
    runViteBuild: vi.fn(),
    runVitest: vi.fn(),
  });

  expect(attempts).toEqual(retry ? [secret, legacy] : [secret]);
  expect(result.checks?.map((c) => c.passed)).toEqual([true, true, !!drains]);
  expect(result.passed).toBe(!!drains);
});
