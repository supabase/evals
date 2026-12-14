import { mkdtempSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  bootStagingBackend,
  liveStagingProjectRefs,
  listStaleStagingProjects,
  resetStagingRegistryForTests,
  selectStagingProjects,
  selectUnmanagedStagingProjects,
  stagingRunPrefix,
  sweepStagingProjects,
  type StagingProjectSummary,
} from './staging-backend.js';

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, hostname: vi.fn(actual.hostname) };
});

const REF = 'abcdefghijklmnopqrst';

type Handler = (req: Request) => Response | Promise<Response>;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function fakeFetch(handlers: Record<string, Handler | Handler[]>) {
  const calls: { key: string; body: string }[] = [];
  const fetchFn = async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const key = `${req.method} ${new URL(req.url).pathname}`;
    calls.push({ key, body: await req.clone().text() });
    const entry = handlers[key];
    if (!entry) return json({ message: `unhandled ${key}` }, 500);
    if (Array.isArray(entry)) {
      const next = entry.length > 1 ? entry.shift() : entry[0];
      return (next as Handler)(req);
    }
    return entry(req);
  };
  return { fetch: fetchFn as typeof fetch, calls };
}

const baseOpts = {
  accessToken: 'sbp_token',
  orgId: 'org-slug',
  pollIntervalMs: 1,
  sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms ? 1 : 0)),
  log: () => {},
};

function recordedSleep() {
  const delays: number[] = [];
  return {
    delays,
    sleep: async (ms: number) => {
      delays.push(ms);
    },
  };
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function happyHandlers(
  overrides: Record<string, Handler | Handler[]> = {}
): Record<string, Handler | Handler[]> {
  return {
    'POST /v1/projects': () => json({ ref: REF }, 201),
    [`GET /v1/projects/${REF}`]: [
      () => json({ status: 'COMING_UP' }),
      () => json({ status: 'ACTIVE_HEALTHY' }),
    ],
    [`POST /v1/projects/${REF}/database/query`]: () => json([{ x: 1 }], 201),
    [`DELETE /v1/projects/${REF}`]: () => json({ id: 1 }),
    ...overrides,
  };
}

afterEach(() => {
  resetStagingRegistryForTests();
  vi.restoreAllMocks();
});

describe('bootStagingBackend', () => {
  it('creates, waits, seeds, and deletes on close', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'staging-'));
    const seed = join(dir, 'project.sql');
    writeFileSync(seed, 'create table t();');
    const { fetch, calls } = fakeFetch(happyHandlers());
    const logs: string[] = [];

    const backend = await bootStagingBackend({
      ...baseOpts,
      projectSeedSql: seed,
      runId: '42',
      region: 'eu-west-1',
      fetch,
      log: (m) => logs.push(m),
    });

    expect(backend.ref).toBe(REF);
    expect(backend.dbPassword).toMatch(/^[0-9a-f]{48}$/);
    const create = JSON.parse(calls[0]?.body ?? '{}');
    expect(create).toMatchObject({
      organization_slug: 'org-slug',
      region: 'eu-west-1',
      db_pass: backend.dbPassword,
    });
    expect(create.name).toMatch(/^evals-42-[0-9a-f]{8}$/);
    expect(
      calls.some(
        (c) =>
          c.key.endsWith('/database/query') &&
          c.body.includes('create table t()')
      )
    ).toBe(true);
    expect(logs.join('\n')).toMatch(
      /create=\d+ms healthy=\d+ms query-ready=\d+ms seeded=\d+ms/
    );
    expect(liveStagingProjectRefs()).toEqual([REF]);

    await backend.close();
    await backend.close();
    expect(calls.filter((c) => c.key.startsWith('DELETE'))).toHaveLength(1);
    expect(liveStagingProjectRefs()).toEqual([]);
  });

  it('rejects logs and functions seeds before any request', async () => {
    const { fetch, calls } = fakeFetch(happyHandlers());
    await expect(
      bootStagingBackend({ ...baseOpts, fetch, logsSeedJsonl: 'logs.jsonl' })
    ).rejects.toThrow(/only supports remote\/project\.sql/);
    await expect(
      bootStagingBackend({ ...baseOpts, fetch, functionsSeedDir: 'functions' })
    ).rejects.toThrow(/only supports remote\/project\.sql/);
    expect(calls).toHaveLength(0);
  });

  it('deletes the project and rethrows on a terminal status', async () => {
    const { fetch, calls } = fakeFetch(
      happyHandlers({
        [`GET /v1/projects/${REF}`]: () => json({ status: 'INIT_FAILED' }),
      })
    );

    await expect(bootStagingBackend({ ...baseOpts, fetch })).rejects.toThrow(
      /INIT_FAILED/
    );
    expect(calls.filter((c) => c.key.startsWith('DELETE'))).toHaveLength(1);
    expect(liveStagingProjectRefs()).toEqual([]);
  });

  it('fails fast on a non-retryable 4xx while polling', async () => {
    const { fetch, calls } = fakeFetch(
      happyHandlers({
        [`GET /v1/projects/${REF}`]: () => json({ message: 'no' }, 403),
      })
    );

    await expect(bootStagingBackend({ ...baseOpts, fetch })).rejects.toThrow(
      /403/
    );
    expect(
      calls.filter((c) => c.key === `GET /v1/projects/${REF}`)
    ).toHaveLength(1);
  });

  it('retries 404 and 5xx while polling and times out at the cap', async () => {
    const { fetch, calls } = fakeFetch(
      happyHandlers({
        [`GET /v1/projects/${REF}`]: [
          () => json({}, 404),
          () => json({}, 503),
          () => json({ status: 'COMING_UP' }),
        ],
      })
    );

    await expect(
      bootStagingBackend({ ...baseOpts, fetch, readyTimeoutMs: 30 })
    ).rejects.toThrow(/not healthy within 30ms/);
    expect(
      calls.filter((c) => c.key === `GET /v1/projects/${REF}`).length
    ).toBeGreaterThan(2);
    expect(calls.some((c) => c.key.startsWith('DELETE'))).toBe(true);
  });

  it('retries the readiness query until it succeeds', async () => {
    const { fetch } = fakeFetch(
      happyHandlers({
        [`GET /v1/projects/${REF}`]: () => json({ status: 'ACTIVE_HEALTHY' }),
        [`POST /v1/projects/${REF}/database/query`]: [
          () => json({}, 500),
          () => json([{ '?column?': 1 }], 201),
        ],
      })
    );

    const backend = await bootStagingBackend({ ...baseOpts, fetch });
    await backend.close();
  });

  it('normalises query results into rows', async () => {
    const { fetch } = fakeFetch(
      happyHandlers({
        [`GET /v1/projects/${REF}`]: () => json({ status: 'ACTIVE_HEALTHY' }),
        [`POST /v1/projects/${REF}/database/query`]: () =>
          json([{ a: 1 }, 'x', { a: 2 }], 201),
      })
    );

    const backend = await bootStagingBackend({ ...baseOpts, fetch });
    await expect(backend.query('select 1')).resolves.toEqual({
      rows: [{ a: 1 }, { a: 2 }],
    });
    await backend.close();
  });

  it('retries delete with exponential backoff within the budget then logs a warning', async () => {
    let deletes = 0;
    const { fetch } = fakeFetch(
      happyHandlers({
        [`GET /v1/projects/${REF}`]: () => json({ status: 'ACTIVE_HEALTHY' }),
        [`DELETE /v1/projects/${REF}`]: () => {
          deletes += 1;
          return json({}, 500);
        },
      })
    );
    const logs: string[] = [];
    const { delays, sleep } = recordedSleep();

    const backend = await bootStagingBackend({
      ...baseOpts,
      fetch,
      sleep,
      log: (m) => logs.push(m),
    });
    delays.length = 0;
    await backend.close();

    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 16000]);
    expect(deletes).toBe(7);
    expect(logs.join('\n')).toMatch(/warning: failed to delete/);
    expect(liveStagingProjectRefs()).toEqual([]);
  });

  it('succeeds after a transient delete failure', async () => {
    let deletes = 0;
    const { fetch } = fakeFetch(
      happyHandlers({
        [`GET /v1/projects/${REF}`]: () => json({ status: 'ACTIVE_HEALTHY' }),
        [`DELETE /v1/projects/${REF}`]: () => {
          deletes += 1;
          return deletes === 1 ? json({}, 502) : json({});
        },
      })
    );
    const logs: string[] = [];

    const backend = await bootStagingBackend({
      ...baseOpts,
      fetch,
      log: (m) => logs.push(m),
    });
    await backend.close();

    expect(deletes).toBe(2);
    expect(logs.join('\n')).not.toMatch(/warning/);
  });

  it('treats a 404 delete as already gone', async () => {
    let deletes = 0;
    const { fetch } = fakeFetch(
      happyHandlers({
        [`GET /v1/projects/${REF}`]: () => json({ status: 'ACTIVE_HEALTHY' }),
        [`DELETE /v1/projects/${REF}`]: () => {
          deletes += 1;
          return json({}, 404);
        },
      })
    );
    const logs: string[] = [];

    const backend = await bootStagingBackend({
      ...baseOpts,
      fetch,
      log: (m) => logs.push(m),
    });
    await backend.close();

    expect(deletes).toBe(1);
    expect(logs.join('\n')).not.toMatch(/warning/);
  });
});

describe('bootStagingBackend resilience', () => {
  const healthy = {
    [`GET /v1/projects/${REF}`]: () => json({ status: 'ACTIVE_HEALTHY' }),
  };

  it('awaits a single delete across concurrent close calls', async () => {
    const gate = deferred();
    let deletes = 0;
    const { fetch } = fakeFetch(
      happyHandlers({
        ...healthy,
        [`DELETE /v1/projects/${REF}`]: async () => {
          deletes += 1;
          await gate.promise;
          return json({});
        },
      })
    );
    const backend = await bootStagingBackend({ ...baseOpts, fetch });

    let secondDone = false;
    const first = backend.close();
    const second = backend.close().then(() => {
      secondDone = true;
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(secondDone).toBe(false);

    gate.resolve();
    await Promise.all([first, second]);
    expect(secondDone).toBe(true);
    expect(deletes).toBe(1);
  });

  it('deletes a project whose create is still in flight when a signal arrives', async () => {
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    const before = process.listeners('SIGTERM');
    const gate = deferred();
    const { fetch, calls } = fakeFetch(
      happyHandlers({
        ...healthy,
        'POST /v1/projects': async () => {
          await gate.promise;
          return json({ ref: REF }, 201);
        },
      })
    );

    const booting = bootStagingBackend({ ...baseOpts, fetch });
    const handler = process
      .listeners('SIGTERM')
      .find((l) => !before.includes(l)) as () => void;
    handler();
    await new Promise((r) => setTimeout(r, 10));
    expect(exit).not.toHaveBeenCalled();

    gate.resolve();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(143));
    expect(calls.filter((c) => c.key.startsWith('DELETE'))).toHaveLength(1);
    await booting.catch(() => undefined);
  });

  it('retries create on 429 honouring Retry-After seconds', async () => {
    const { fetch, calls } = fakeFetch(
      happyHandlers({
        ...healthy,
        'POST /v1/projects': [
          () =>
            new Response('{}', {
              status: 429,
              headers: { 'retry-after': '7' },
            }),
          () => json({ ref: REF }, 201),
        ],
      })
    );
    const { delays, sleep } = recordedSleep();

    const backend = await bootStagingBackend({ ...baseOpts, fetch, sleep });

    expect(calls.filter((c) => c.key === 'POST /v1/projects')).toHaveLength(2);
    expect(delays[0]).toBe(7000);
    await backend.close();
  });

  it('honours a Retry-After HTTP date on delete 503', async () => {
    const retryAt = new Date(Date.now() + 10_000).toUTCString();
    let deletes = 0;
    const { fetch } = fakeFetch(
      happyHandlers({
        ...healthy,
        [`DELETE /v1/projects/${REF}`]: () => {
          deletes += 1;
          return deletes === 1
            ? new Response('{}', {
                status: 503,
                headers: { 'retry-after': retryAt },
              })
            : json({});
        },
      })
    );
    const { delays, sleep } = recordedSleep();
    const backend = await bootStagingBackend({ ...baseOpts, fetch, sleep });
    delays.length = 0;
    await backend.close();

    expect(deletes).toBe(2);
    expect(delays).toHaveLength(1);
    expect(delays[0]).toBeGreaterThanOrEqual(8_000);
    expect(delays[0]).toBeLessThanOrEqual(10_000);
  });

  it('gives up on create after three attempts', async () => {
    let creates = 0;
    const { fetch } = fakeFetch(
      happyHandlers({
        'POST /v1/projects': () => {
          creates += 1;
          return json({}, 503);
        },
      })
    );

    await expect(
      bootStagingBackend({ ...baseOpts, fetch, sleep: async () => {} })
    ).rejects.toThrow(/failed to create staging project .*503/);
    expect(creates).toBe(3);
  });

  it('does not retry create on a 4xx', async () => {
    let creates = 0;
    const { fetch } = fakeFetch(
      happyHandlers({
        'POST /v1/projects': () => {
          creates += 1;
          return json({ message: 'bad org' }, 400);
        },
      })
    );

    await expect(bootStagingBackend({ ...baseOpts, fetch })).rejects.toThrow(
      /bad org/
    );
    expect(creates).toBe(1);
  });

  describe('create after an ambiguous failure', () => {
    function createFlow(first: Handler, listed: (name: string) => unknown[]) {
      let creates = 0;
      let name = '';
      const { fetch, calls } = fakeFetch(
        happyHandlers({
          ...healthy,
          'POST /v1/projects': async (req) => {
            creates += 1;
            if (creates === 1) {
              name = JSON.parse(await req.text()).name;
              return first(req);
            }
            return json({ ref: REF }, 201);
          },
          'GET /v1/projects': () => json(listed(name)),
        })
      );
      return { fetch, calls, creates: () => creates };
    }

    it('adopts a project that exists after a 5xx instead of posting again', async () => {
      const flow = createFlow(
        () => json({}, 502),
        (name) => [{ ref: REF, name, status: 'COMING_UP' }]
      );

      const backend = await bootStagingBackend({
        ...baseOpts,
        fetch: flow.fetch,
        sleep: async () => {},
      });

      expect(backend.ref).toBe(REF);
      expect(flow.creates()).toBe(1);
      expect(liveStagingProjectRefs()).toEqual([REF]);
      await backend.close();
    });

    it('adopts a project that exists after a transport error', async () => {
      const flow = createFlow(
        () => {
          throw new TypeError('fetch failed');
        },
        (name) => [{ ref: REF, name }]
      );

      const backend = await bootStagingBackend({
        ...baseOpts,
        fetch: flow.fetch,
        sleep: async () => {},
      });

      expect(backend.ref).toBe(REF);
      expect(flow.creates()).toBe(1);
      expect(liveStagingProjectRefs()).toEqual([REF]);
      await backend.close();
    });

    it('resubmits when no project carries the generated name', async () => {
      const flow = createFlow(
        () => json({}, 503),
        () => [{ ref: 'otherrefxxxxxxxxxxxx', name: 'evals-other-12345678' }]
      );

      const backend = await bootStagingBackend({
        ...baseOpts,
        fetch: flow.fetch,
        sleep: async () => {},
      });

      expect(backend.ref).toBe(REF);
      expect(flow.creates()).toBe(2);
      await backend.close();
    });

    it('ignores a removed project with the same name', async () => {
      const flow = createFlow(
        () => json({}, 503),
        (name) => [{ ref: REF, name, status: 'REMOVED' }]
      );

      const backend = await bootStagingBackend({
        ...baseOpts,
        fetch: flow.fetch,
        sleep: async () => {},
      });

      expect(flow.creates()).toBe(2);
      expect(backend.ref).toBe(REF);
      await backend.close();
    });

    it('does not look projects up after a clean 4xx or 429', async () => {
      const flow = createFlow(
        () =>
          new Response('{}', { status: 429, headers: { 'retry-after': '1' } }),
        (name) => [{ ref: REF, name }]
      );

      const backend = await bootStagingBackend({
        ...baseOpts,
        fetch: flow.fetch,
        sleep: async () => {},
      });

      expect(flow.creates()).toBe(2);
      expect(flow.calls.some((c) => c.key === 'GET /v1/projects')).toBe(false);
      await backend.close();
    });

    it('adopts a project after the final attempt fails ambiguously', async () => {
      let name = '';
      const listed = vi
        .fn<() => Response>()
        .mockReturnValueOnce(json([]))
        .mockReturnValueOnce(json([]))
        .mockImplementation(() => json([{ ref: REF, name }]));
      const { fetch } = fakeFetch(
        happyHandlers({
          ...healthy,
          'POST /v1/projects': async (req) => {
            name = JSON.parse(await req.text()).name;
            return json({}, 503);
          },
          'GET /v1/projects': () => listed(),
        })
      );

      const backend = await bootStagingBackend({
        ...baseOpts,
        fetch,
        sleep: async () => {},
      });

      expect(backend.ref).toBe(REF);
      await backend.close();
    });
  });

  describe('wall-clock request timeouts', () => {
    function hangingFetch(
      inner: typeof fetch,
      hangOn: (key: string) => boolean
    ) {
      let hung = 0;
      const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const req =
          input instanceof Request ? input.clone() : new Request(input, init);
        const key = `${req.method} ${new URL(req.url).pathname}`;
        if (!hangOn(key)) return inner(input, init);
        hung += 1;
        return new Promise<Response>((_, reject) => {
          req.signal.addEventListener('abort', () => reject(req.signal.reason));
        });
      }) as typeof fetch;
      return { fetch: fetchFn, hung: () => hung };
    }

    it('aborts a hung delete at the budget and logs a warning', async () => {
      const { fetch: inner } = fakeFetch(happyHandlers(healthy));
      const hang = hangingFetch(inner, (key) => key.startsWith('DELETE'));
      const logs: string[] = [];
      const backend = await bootStagingBackend({
        ...baseOpts,
        fetch: hang.fetch,
        deleteBudgetMs: 50,
        log: (m) => logs.push(m),
      });

      const startedAt = Date.now();
      await backend.close();

      expect(Date.now() - startedAt).toBeLessThan(2_000);
      expect(hang.hung()).toBe(1);
      expect(logs.join('\n')).toMatch(/warning: failed to delete/);
      expect(liveStagingProjectRefs()).toEqual([]);
    });

    it('aborts a hung readiness request at the deadline', async () => {
      const { fetch: inner } = fakeFetch(happyHandlers());
      const hang = hangingFetch(
        inner,
        (key) => key === `GET /v1/projects/${REF}`
      );

      const startedAt = Date.now();
      await expect(
        bootStagingBackend({
          ...baseOpts,
          fetch: hang.fetch,
          readyTimeoutMs: 50,
        })
      ).rejects.toThrow(/not healthy within 50ms/);

      expect(Date.now() - startedAt).toBeLessThan(2_000);
      expect(hang.hung()).toBeGreaterThanOrEqual(1);
    });
  });

  it('treats 409 "already removing" as a successful delete', async () => {
    let deletes = 0;
    const { fetch } = fakeFetch(
      happyHandlers({
        ...healthy,
        [`DELETE /v1/projects/${REF}`]: () => {
          deletes += 1;
          return json({ message: 'Project is already being removed' }, 409);
        },
      })
    );
    const logs: string[] = [];
    const backend = await bootStagingBackend({
      ...baseOpts,
      fetch,
      log: (m) => logs.push(m),
    });
    await backend.close();

    expect(deletes).toBe(1);
    expect(logs.join('\n')).not.toMatch(/warning/);
  });

  it('keeps retrying an unrelated 409 delete', async () => {
    let deletes = 0;
    const { fetch } = fakeFetch(
      happyHandlers({
        ...healthy,
        [`DELETE /v1/projects/${REF}`]: () => {
          deletes += 1;
          return json({ message: 'conflict' }, 409);
        },
      })
    );
    const backend = await bootStagingBackend({
      ...baseOpts,
      fetch,
      sleep: async () => {},
    });
    await backend.close();
    expect(deletes).toBeGreaterThan(1);
  });

  it('writes the default log to stderr', async () => {
    const write = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    const { fetch } = fakeFetch(
      happyHandlers({
        ...healthy,
        [`DELETE /v1/projects/${REF}`]: () => json({}, 400),
      })
    );
    const backend = await bootStagingBackend({
      ...baseOpts,
      log: undefined,
      fetch,
      sleep: async () => {},
    });
    await backend.close();

    const output = write.mock.calls.map(([chunk]) => String(chunk)).join('');
    expect(output).toMatch(/\[staging\] project .* ready/);
    expect(output).toMatch(/\[staging\] warning: failed to delete/);
  });
});

describe('staging signal handlers', () => {
  it('deletes every live project and exits with the signal code', async () => {
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    const before = process.listeners('SIGTERM');
    const { fetch, calls } = fakeFetch(
      happyHandlers({
        [`GET /v1/projects/${REF}`]: () => json({ status: 'ACTIVE_HEALTHY' }),
      })
    );

    await bootStagingBackend({ ...baseOpts, fetch });
    const handler = process
      .listeners('SIGTERM')
      .find((l) => !before.includes(l)) as () => void;
    expect(handler).toBeTypeOf('function');
    expect(process.listeners('SIGINT').length).toBeGreaterThan(0);

    handler();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(143));
    expect(calls.filter((c) => c.key.startsWith('DELETE'))).toHaveLength(1);
  });

  it('exits 130 for SIGINT and removes handlers on reset', async () => {
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    const before = process.listeners('SIGINT');
    const { fetch } = fakeFetch(
      happyHandlers({
        [`GET /v1/projects/${REF}`]: () => json({ status: 'ACTIVE_HEALTHY' }),
      })
    );

    await bootStagingBackend({ ...baseOpts, fetch });
    const added = process
      .listeners('SIGINT')
      .filter((l) => !before.includes(l));
    expect(added).toHaveLength(1);

    (added[0] as () => void)();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(130));

    resetStagingRegistryForTests();
    expect(process.listeners('SIGINT')).toEqual(before);
  });

  it('keeps its SIGINT listener attached while cleanup runs', async () => {
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    const before = process.listeners('SIGINT');
    let releaseDelete: (() => void) | undefined;
    const { fetch } = fakeFetch(
      happyHandlers({
        [`GET /v1/projects/${REF}`]: () => json({ status: 'ACTIVE_HEALTHY' }),
        [`DELETE /v1/projects/${REF}`]: () =>
          new Promise<Response>((resolve) => {
            releaseDelete = () => resolve(json({}));
          }),
      })
    );

    await bootStagingBackend({ ...baseOpts, fetch });
    process.emit('SIGINT');

    expect(
      process.listeners('SIGINT').filter((l) => !before.includes(l))
    ).toHaveLength(1);
    expect(exit).not.toHaveBeenCalled();

    await vi.waitFor(() => expect(releaseDelete).toBeTypeOf('function'));
    releaseDelete?.();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(130));
  });

  it('ignores a duplicate signal but force-exits on a later one', async () => {
    const exit = vi
      .spyOn(process, 'exit')
      .mockImplementation((() => undefined) as never);
    const { fetch } = fakeFetch(
      happyHandlers({
        [`GET /v1/projects/${REF}`]: () => json({ status: 'ACTIVE_HEALTHY' }),
        [`DELETE /v1/projects/${REF}`]: () => new Promise<Response>(() => {}),
      })
    );

    await bootStagingBackend({ ...baseOpts, fetch });
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1_000_000);
    process.emit('SIGINT');
    process.emit('SIGINT');
    expect(exit).not.toHaveBeenCalled();

    now.mockReturnValue(1_002_500);
    process.emit('SIGINT');
    expect(exit).toHaveBeenCalledWith(130);
    now.mockRestore();
  });
});

describe('selectStagingProjects', () => {
  const now = new Date('2026-01-01T12:00:00Z');
  const project = (
    over: Partial<StagingProjectSummary> & { name: string }
  ): StagingProjectSummary => ({
    ref: over.name,
    organization_id: 'org',
    created_at: '2026-01-01T11:59:00Z',
    ...over,
  });
  const projects = [
    project({ name: 'evals-100-aaaaaaaa' }),
    project({ name: 'evals-200-bbbbbbbb' }),
    project({ name: 'evals-100-cccccccc', organization_id: 'other' }),
    project({ name: 'prod-db' }),
    project({
      name: 'evals-300-dddddddd',
      created_at: '2026-01-01T08:00:00Z',
    }),
    project({
      name: 'evals-400-eeeeeeee',
      organization_id: undefined,
      organization_slug: 'org',
      created_at: '2026-01-01T08:00:00Z',
    }),
  ];

  it('selects by run id within the org and prefix', () => {
    expect(
      selectStagingProjects(projects, { orgId: 'org', runId: '100', now }).map(
        (p) => p.name
      )
    ).toEqual(['evals-100-aaaaaaaa']);
  });

  it('does not match a run id that is only a prefix of another', () => {
    expect(
      selectStagingProjects([project({ name: 'evals-1000-aaaaaaaa' })], {
        orgId: 'org',
        runId: '100',
        now,
      })
    ).toEqual([]);
  });

  it('selects by age, matching org id or slug', () => {
    expect(
      selectStagingProjects(projects, {
        orgId: 'org',
        olderThanMinutes: 180,
        now,
      }).map((p) => p.name)
    ).toEqual(['evals-300-dddddddd', 'evals-400-eeeeeeee']);
  });

  it('skips projects that are going down or removed', () => {
    const inactive = [
      project({ name: 'evals-100-gggggggg', status: 'GOING_DOWN' }),
      project({ name: 'evals-100-rrrrrrrr', status: 'REMOVED' }),
      project({ name: 'evals-100-hhhhhhhh', status: 'ACTIVE_HEALTHY' }),
    ];
    expect(
      selectStagingProjects(inactive, {
        orgId: 'org',
        runId: '100',
        now,
      }).map((p) => p.name)
    ).toEqual(['evals-100-hhhhhhhh']);
  });

  it('selects unprefixed old projects as unmanaged', () => {
    const mixed = [
      project({ name: 'shared-db', created_at: '2026-01-01T08:00:00Z' }),
      project({ name: 'fresh-db' }),
      project({
        name: 'other-org-db',
        organization_id: 'other',
        created_at: '2026-01-01T08:00:00Z',
      }),
      project({ name: 'evals-1-aaaaaaaa', created_at: '2026-01-01T08:00:00Z' }),
    ];
    expect(
      selectUnmanagedStagingProjects(mixed, {
        orgId: 'org',
        olderThanMinutes: 180,
        now,
      }).map((p) => p.name)
    ).toEqual(['shared-db']);
  });

  it('selects nothing without a criterion', () => {
    expect(selectStagingProjects(projects, { orgId: 'org', now })).toEqual([]);
  });

  it('builds the run prefix', () => {
    expect(stagingRunPrefix('7')).toBe('evals-7-');
  });

  it('scopes the local prefix to the host and user', () => {
    const local = stagingRunPrefix();
    expect(local).toMatch(/^evals-local-[0-9a-f]{8}-$/);
    expect(stagingRunPrefix()).toBe(local);
    expect(stagingRunPrefix('local')).toBe(local);

    vi.mocked(hostname).mockReturnValueOnce('another-host');
    expect(stagingRunPrefix()).not.toBe(local);
  });
});

describe('sweepStagingProjects', () => {
  it('deletes selected projects and reports failures', async () => {
    const list = [
      {
        ref: 'aaaaaaaaaaaaaaaaaaaa',
        name: 'evals-9-1',
        organization_id: 'org',
      },
      {
        ref: 'bbbbbbbbbbbbbbbbbbbb',
        name: 'evals-9-2',
        organization_id: 'org',
      },
      {
        ref: 'cccccccccccccccccccc',
        name: 'evals-8-3',
        organization_id: 'org',
      },
    ];
    const { fetch } = fakeFetch({
      'GET /v1/projects': () => json(list),
      'DELETE /v1/projects/aaaaaaaaaaaaaaaaaaaa': () => json({}),
      'DELETE /v1/projects/bbbbbbbbbbbbbbbbbbbb': () => json({}, 500),
    });

    const result = await sweepStagingProjects({
      accessToken: 't',
      orgId: 'org',
      runId: '9',
      fetch,
      sleep: async () => {},
    });

    expect(result.deleted).toEqual(['aaaaaaaaaaaaaaaaaaaa']);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]?.ref).toBe('bbbbbbbbbbbbbbbbbbbb');
  });

  it('never runs more than five deletes at once', async () => {
    const list = Array.from({ length: 12 }, (_, i) => ({
      ref: `ref${String(i).padStart(2, '0')}`,
      name: `evals-9-${i}`,
      organization_id: 'org',
    }));
    let active = 0;
    let peak = 0;
    const handlers: Record<string, Handler> = {
      'GET /v1/projects': () => json(list),
    };
    for (const { ref } of list) {
      handlers[`DELETE /v1/projects/${ref}`] = async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 5));
        active -= 1;
        return json({});
      };
    }
    const { fetch } = fakeFetch(handlers);

    const result = await sweepStagingProjects({
      accessToken: 't',
      orgId: 'org',
      runId: '9',
      fetch,
    });

    expect(result.deleted).toHaveLength(12);
    expect(peak).toBe(5);
  });

  it('reports old unprefixed projects as unmanaged without deleting them', async () => {
    const list = [
      {
        ref: 'mmmmmmmmmmmmmmmmmmmm',
        name: 'shared-db',
        organization_id: 'org',
        created_at: '2020-01-01T00:00:00Z',
      },
      {
        ref: 'nnnnnnnnnnnnnnnnnnnn',
        name: 'evals-1-old',
        organization_id: 'org',
        created_at: '2020-01-01T00:00:00Z',
      },
    ];
    const { fetch, calls } = fakeFetch({
      'GET /v1/projects': () => json(list),
      'DELETE /v1/projects/nnnnnnnnnnnnnnnnnnnn': () => json({}),
    });
    const logs: string[] = [];

    const result = await sweepStagingProjects({
      accessToken: 't',
      orgId: 'org',
      olderThanMinutes: 60,
      fetch,
      log: (m) => logs.push(m),
    });

    expect(result.unmanaged.map((p) => p.ref)).toEqual([
      'mmmmmmmmmmmmmmmmmmmm',
    ]);
    expect(result.deleted).toEqual(['nnnnnnnnnnnnnnnnnnnn']);
    expect(calls.map((c) => c.key)).not.toContain(
      'DELETE /v1/projects/mmmmmmmmmmmmmmmmmmmm'
    );
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/shared-db.*mmmmmmmmmmmmmmmmmmmm/);
  });
});

describe('listStaleStagingProjects', () => {
  it('throws a clear error when the list request fails', async () => {
    const { fetch } = fakeFetch({
      'GET /v1/projects': () => json({ message: 'forbidden' }, 403),
    });

    await expect(
      listStaleStagingProjects({
        accessToken: 't',
        orgId: 'org',
        olderThanMinutes: 1,
        fetch,
      })
    ).rejects.toThrow(/failed to list staging projects: HTTP 403.*forbidden/);
  });
});
