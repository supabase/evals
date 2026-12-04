import { mkdtemp, readFile, stat, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { type SparkScoringContext, sparkRuntime } from './runtime.js';
import { SPARK_TEST_KEYS, sparkScorer } from './runtime-stub.js';

afterEach(() => vi.unstubAllGlobals());

it('creates fresh projects, seeds before execution and reads scoring state', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'spark-runtime-'));
  const fixture = join(dir, 'project.sql');
  await writeFile(fixture, 'create table tasks (id integer);');
  let projectCount = 0;
  const fetchMock = vi.fn(async (url: URL, options?: RequestInit) => {
    if (url.pathname === '/v1/projects') {
      projectCount++;
      return Response.json({
        ref: `project${projectCount}`,
        url: `https://project${projectCount}.example`,
        api_keys: [
          { type: 'secret', api_key: 'secret' },
          { type: 'publishable', api_key: 'publishable' },
        ],
      });
    }
    expect(options?.headers).toEqual({
      apikey: 'secret',
      'content-type': 'application/json',
    });
    if (url.pathname === '/system/v1/migrations') {
      expect(JSON.parse(String(options?.body))).toEqual({
        version: '1',
        name: 'eval_fixture',
        sql: 'create table tasks (id integer);',
      });
      return Response.json({});
    }
    expect(url.pathname).toBe('/database/query');
    expect(JSON.parse(String(options?.body))).toEqual({
      query: 'select 1',
    });
    return Response.json([{ value: 1 }]);
  });
  vi.stubGlobal('fetch', fetchMock);
  try {
    const redactionPath = join(dir, 'redactions.json');
    const runtime = sparkRuntime(
      'https://control.example',
      'http://proxy.example',
      redactionPath
    );
    const session = await runtime.startSession({ projectSeedSql: fixture });
    expect(session.mountDockerSocket).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(await readFile(redactionPath, 'utf8'))).toEqual([
      'project1',
      'https://project1.example',
      'project1.example',
      'secret',
      'publishable',
    ]);
    expect((await stat(redactionPath)).mode & 0o777).toBe(0o600);
    expect(session.env?.SPARK_PROJECT_URL).toBe('https://project1.example');
    expect(session.env?.HTTPS_PROXY).toBe('http://proxy.example');
    expect(session.env?.NO_PROXY).toContain('.openai.com');
    expect(session.env?.NODE_USE_ENV_PROXY).toBe('1');
    expect(session.mcpServers).toEqual({});
    expect(await session.scoringContext.query('select 1')).toEqual({
      rows: [{ value: 1 }],
    });
    const next = await runtime.startSession({});
    expect(next.scoringContext.ref).not.toBe(session.scoringContext.ref);
    await session.close();
    await next.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('getClient uses the publishable key, client the secret key', async () => {
  const seen: Record<string, string | null> = {};
  await sparkScorer(
    async (ctx) => {
      const { getClient, client } = ctx as unknown as SparkScoringContext;
      const first = getClient();
      expect(getClient()).not.toBe(first);
      await first.from('publishable_table').select('id');
      await client.from('secret_table').select('id');
      return { checks: [] };
    },
    (url, init, request) => {
      const headers = new Headers(request ? request.headers : init?.headers);
      seen[url.pathname.split('/').pop() ?? ''] = headers.get('apikey');
      return Response.json([]);
    }
  );
  expect(seen).toEqual({
    publishable_table: SPARK_TEST_KEYS.publishable,
    secret_table: SPARK_TEST_KEYS.secret,
  });
});

it('retries a server error but not a client error', async () => {
  let queries = 0;
  const result = await sparkScorer(
    (ctx) => ctx.query('select 1'),
    () =>
      ++queries > 1
        ? Response.json([{ value: 1 }])
        : new Response('busy', { status: 503 })
  );
  expect(result).toEqual({ rows: [{ value: 1 }] });

  queries = 0;
  await expect(
    sparkScorer(
      (ctx) => ctx.query('select nope'),
      () => {
        queries++;
        return new Response('syntax error', { status: 400 });
      }
    )
  ).rejects.toThrow('(400)');
  expect(queries).toBe(1);
});

it('does not retry a 200 response with an invalid body', async () => {
  let queries = 0;
  await expect(
    sparkScorer(
      (ctx) => ctx.query('select 1'),
      () => {
        queries++;
        return Response.json({ not: 'rows' });
      }
    )
  ).rejects.toThrow();
  expect(queries).toBe(1);
});

it('retries a connection drop while reading a 200 body', async () => {
  let queries = 0;
  const result = await sparkScorer(
    (ctx) => ctx.query('select 1'),
    () =>
      ++queries > 1
        ? Response.json([{ value: 1 }])
        : new Response(
            new ReadableStream({
              start: (controller) => controller.error(new Error('dropped')),
            })
          )
  );
  expect(result).toEqual({ rows: [{ value: 1 }] });
});

it('rejects configuration and unsupported fixtures before provisioning', async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  await expect(sparkRuntime('').startSession({})).rejects.toThrow(
    'SPARK_API_URL'
  );
  await expect(
    sparkRuntime('https://control.example').startSession({
      logsSeedJsonl: 'logs.jsonl',
    })
  ).rejects.toThrow('project.sql');
  await expect(
    sparkRuntime('https://control.example').startSession({
      projectSeedSql: '/missing-fixture.sql',
    })
  ).rejects.toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
});

it('rejects failed provisioning and missing project keys', async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(new Response('', { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({ ref: 'p', url: 'https://p.example', api_keys: [] })
    );
  vi.stubGlobal('fetch', fetchMock);
  const runtime = sparkRuntime('https://control.example');
  await expect(runtime.startSession({})).rejects.toThrow('503');
  await expect(runtime.startSession({})).rejects.toThrow('missing API keys');
});

it('stops setup when Spark rejects the fixture', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'spark-fixture-'));
  const fixture = join(dir, 'project.sql');
  await writeFile(fixture, 'invalid SQL');
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        ref: 'project',
        url: 'https://project.example',
        api_keys: [
          { type: 'secret', api_key: 'secret' },
          { type: 'publishable', api_key: 'publishable' },
        ],
      })
    )
    .mockResolvedValueOnce(new Response('fixture rejected', { status: 400 }));
  vi.stubGlobal('fetch', fetchMock);
  try {
    await expect(
      sparkRuntime('https://control.example').startSession({
        projectSeedSql: fixture,
      })
    ).rejects.toThrow('Spark fixture failed (400): fixture rejected');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
