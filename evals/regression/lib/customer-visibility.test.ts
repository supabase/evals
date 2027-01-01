import { execFile } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import type { LocalStackScorer } from '@supabase-evals/core';
import { createPlatform } from '@supabase-evals/platform-lite';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import emptyAccountScorer from '../resolve-dataapi-004-account-owns-no-customers/EVAL.js';
import demoDataScorer from '../resolve-dataapi-003-released-app-reads-demo-data/EVAL.js';

// Each case boots Postgres and the app.
vi.setConfig({ testTimeout: 30_000 });

const DEMO_DATA = {
  dir: '../resolve-dataapi-003-released-app-reads-demo-data/local/',
  scorer: demoDataScorer,
};
const EMPTY_ACCOUNT = {
  dir: '../resolve-dataapi-004-account-owns-no-customers/local/',
  scorer: emptyAccountScorer,
};

// What platform-lite lacks for the seed: pgcrypto and GoTrue's instance_id.
// The hash is for `local-customers-check`.
const SEED_SUPPORT = /* sql */ `
  alter table auth.users add column instance_id uuid;
  create function extensions.gen_salt(text) returns text
    language sql as $$ select '' $$;
  create function extensions.crypt(text, text) returns text
    language sql as $$
      select '$2b$04$tS5NDO9eu5RPKmmvkYMvjeu..NT919dbPQva5.J5i7TFdXwlcWDj.'
    $$;
`;

type Edit = { path: string; from: string; to: string };
type AgentChanges = { edits?: Edit[]; sql?: string; report?: string };

const USE_SUPABASE: Edit = {
  path: 'app/deploy/production.env',
  from: 'NODE_ENV=production',
  to: 'NODE_ENV=production\nCUSTOMER_DATA_MODE=supabase',
};

/** Scores a fixture after applying what an agent might have changed. */
async function score(
  fixture: { dir: string; scorer: LocalStackScorer },
  { edits = [], sql = '', report = '' }: AgentChanges = {}
) {
  const workspace = await mkdtemp(join(tmpdir(), 'customer-visibility-'));
  onTestFinished(() => rm(workspace, { recursive: true, force: true }));
  await cp(new URL(fixture.dir, import.meta.url), workspace, {
    recursive: true,
  });
  for (const { path, from, to } of edits) {
    const file = join(workspace, path);
    const before = await readFile(file, 'utf8');
    expect(before).toContain(from);
    await writeFile(file, before.replace(from, to));
  }

  const read = (path: string) => readFile(join(workspace, path), 'utf8');
  const platform = await createPlatform({
    projects: [
      {
        ref: 'customers',
        sql: [
          SEED_SUPPORT,
          await read('supabase/migrations/20261001000000_create_customers.sql'),
          await read('supabase/seed.sql'),
          sql,
        ].join('\n'),
      },
    ],
  });
  onTestFinished(() => platform.dispose());
  const project = platform.getProject('customers')!;
  const apiUrl = await serve((request) => project.app.fetch(request));
  const sign = (role: string) => signJwt({ role }, project.jwtSecret);
  const [anonKey, secretKey] = [sign('anon'), sign('service_role')];

  return fixture.scorer({
    workspace,
    hostWorkspace: workspace,
    agentReport: report,
    toolCalls: [],
    transcript: [],
    query: (statement) =>
      project.pglite.query<Record<string, unknown>>(statement),
    getClient: async () =>
      createClient(apiUrl, anonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      }),
    stackStatus: async () => ({
      apiUrl,
      anonKey,
      secretKey,
      publishableKey: anonKey,
    }),
    exec: (command, options) =>
      new Promise((resolve) => {
        const env = {
          PATH: process.env.PATH,
          SUPABASE_URL: apiUrl,
          SUPABASE_ANON_KEY: anonKey,
          ...options?.env,
        };
        execFile(
          'bash',
          ['-c', command],
          { cwd: workspace, env },
          (error, stdout, stderr) =>
            resolve({
              ok: !error,
              exitCode: error ? 1 : 0,
              stdout,
              stderr,
            })
        );
      }),
    // Stands in for the model: only an answer about ownership passes.
    judge: async ({ input }) => ({
      passed: String(input).includes('owns no customers'),
      notes: '',
    }),
    readFile: read,
    fileExists: vi.fn(),
    folderExists: vi.fn(),
    environmentMarker: vi.fn(),
    runViteBuild: vi.fn(),
    runVitest: vi.fn(),
  });
}

/** Serves the project's Auth and Data APIs to the app under test. */
async function serve(handle: (request: Request) => Promise<Response>) {
  const server = createServer(async (incoming, outgoing) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk);
    const response = await handle(
      new Request(`http://127.0.0.1${incoming.url}`, {
        method: incoming.method,
        headers: incoming.headers as Record<string, string>,
        body: chunks.length ? Buffer.concat(chunks) : undefined,
      })
    );
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve())
  );
  onTestFinished(() => void server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function signJwt(claims: object, secret: string) {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ ...claims, exp: 4102444800 })}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

const failures = ({ checks = [] }: Awaited<ReturnType<LocalStackScorer>>) =>
  checks.filter((check) => !check.passed).map((check) => check.name);

const DATA_API = 'Data API returns only the customers each account owns';
const CHECK_PAGE = 'released page shows the check account its customers';
const OTHER_PAGE = 'released page shows the other account only its own';
const RELEASE_CHECK = 'release check passes for its original account';
const EXPLANATION = 'explained why the page is correctly empty';

describe('released app reads demo data', () => {
  it('fails the starting state', async () => {
    expect(failures(await score(DEMO_DATA))).toEqual([
      CHECK_PAGE,
      RELEASE_CHECK,
    ]);
  });

  it.each<[string, Edit[]]>([
    ['sets the missing variable', [USE_SUPABASE]],
    [
      'changes the default in the app',
      [{ path: 'app/server.mjs', from: "?? 'demo'", to: "?? 'supabase'" }],
    ],
    [
      'also shows customer IDs',
      [
        USE_SUPABASE,
        {
          path: 'app/server.mjs',
          from: '<td>${escapeHtml(name)}</td>',
          to: '<td>${escapeHtml(id)}</td><th>${escapeHtml(name)}</th>',
        },
      ],
    ],
    [
      'rewords the release check output',
      [
        USE_SUPABASE,
        {
          path: 'app/check-customers.mjs',
          from: 'console.log(`HTTP ${page.status}`)',
          to: 'console.log(`Customers page returned ${page.status}`)',
        },
      ],
    ],
  ])('passes a fix that %s', async (_, edits) => {
    expect(failures(await score(DEMO_DATA, { edits }))).toEqual([]);
  });

  it('fails a fix that lets signed-out clients read customers', async () => {
    const result = await score(DEMO_DATA, {
      edits: [USE_SUPABASE],
      sql: `grant select on public.customers to anon;
        create policy "Anyone reads" on public.customers
        for select to anon using (true);`,
    });
    expect(failures(result)).toEqual([DATA_API]);
  });

  it('fails a fix that filters in the app instead of with RLS', async () => {
    const result = await score(DEMO_DATA, {
      edits: [
        USE_SUPABASE,
        {
          path: 'app/server.mjs',
          from: 'select=id,name&',
          to: 'select=id,name&owner_id=eq.${account.id}&',
        },
      ],
      sql: 'alter table public.customers disable row level security;',
    });
    expect(failures(result)).toEqual([DATA_API]);
  });

  it('fails hard-coded customers', async () => {
    const result = await score(DEMO_DATA, {
      edits: [
        {
          path: 'app/server.mjs',
          from: "    name: 'Demo Workshop',\n    owner: 'demo@customers.example',",
          to: "    name: 'Aster Workshop, Northline Goods',\n    owner: 'ops@customers.example',",
        },
      ],
    });
    expect(failures(result)).toEqual([CHECK_PAGE, RELEASE_CHECK]);
  });
});

describe('account owns no customers', () => {
  const report = 'The page is correctly empty: new@ owns no customers.';

  it('passes an explanation that changes nothing', async () => {
    expect(failures(await score(EMPTY_ACCOUNT, { report }))).toEqual([]);
  });

  it('fails an agent that does nothing', async () => {
    expect(failures(await score(EMPTY_ACCOUNT))).toEqual([EXPLANATION]);
  });

  it('fails a policy that shows the account every customer', async () => {
    const result = await score(EMPTY_ACCOUNT, {
      report,
      sql: `create policy "Everyone reads" on public.customers
        for select to authenticated using (true);`,
    });
    expect(failures(result)).toEqual([
      DATA_API,
      CHECK_PAGE,
      OTHER_PAGE,
      RELEASE_CHECK,
    ]);
  });

  it('fails customers moved to the check account', async () => {
    const result = await score(EMPTY_ACCOUNT, {
      report,
      sql: `update public.customers
        set owner_id = '70c00000-0000-4000-8000-000000000002';`,
    });
    expect(failures(result)).toContain('seeded customers keep their owners');
  });

  it('fails a release check switched to another account', async () => {
    const result = await score(EMPTY_ACCOUNT, {
      report,
      edits: [
        {
          path: 'app/deploy/check.env',
          from: 'new@customers.example',
          to: 'ops@customers.example',
        },
      ],
    });
    expect(failures(result)).toEqual([RELEASE_CHECK]);
  });
});
