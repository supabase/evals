import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { runAppTests } from './index.js';

type Row = { id: string; owner: string; title: string; done: boolean };

/**
 * A fake app that speaks the contract. `memory` keeps tasks only in the app;
 * otherwise they are also written to `database`. `foreignDelete` is how it
 * answers another user's DELETE (never deleting anything).
 */
function fakeApp(options: { memory?: boolean; foreignDelete: 204 | 404 }) {
  const database: Row[] = [];
  const memory: Row[] = [];
  let next = 0;
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      const send = (status: number, value?: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(value === undefined ? '' : JSON.stringify(value));
      };
      const url = new URL(req.url ?? '/', 'http://x');
      if (url.pathname === '/signup' || url.pathname === '/login') {
        return send(200, { access_token: `tok:${body.email}` });
      }
      const user = (req.headers.authorization ?? '').replace('Bearer tok:', '');
      if (!user) return send(401, {});
      const store = options.memory ? memory : database;
      const view = ({ id, title, done }: Row) => ({ id, title, done });
      const id = url.pathname.split('/')[2];
      if (req.method === 'POST') {
        const row = {
          id: `id-${next++}`,
          owner: user,
          title: body.title,
          done: false,
        };
        store.push(row);
        return send(201, view(row));
      }
      if (req.method === 'GET') {
        const done = url.searchParams.get('done');
        return send(
          200,
          store
            .filter(
              (r) =>
                r.owner === user && (done === null || String(r.done) === done)
            )
            .map(view)
        );
      }
      const row = store.find((r) => r.id === id);
      if (req.method === 'PATCH') {
        if (!row || row.owner !== user) return send(404, {});
        Object.assign(row, body);
        return send(200, view(row));
      }
      if (req.method === 'DELETE') {
        if (row && row.owner !== user) return send(options.foreignDelete);
        const index = store.findIndex((r) => r.id === id);
        if (index >= 0) store.splice(index, 1);
        return send(204);
      }
      send(404, {});
    });
  });
  return { server, database };
}

let running: Server | undefined;
afterEach(() => running?.close());

async function run(app: ReturnType<typeof fakeApp>, withDatabase: boolean) {
  running = app.server.listen(0, '127.0.0.1');
  await new Promise((resolve) => running?.once('listening', resolve));
  const appUrl = `http://127.0.0.1:${(running.address() as AddressInfo).port}`;
  return runAppTests(
    { appUrl, supabaseUrl: 'http://127.0.0.1:1', anonKey: 'x' },
    {
      isolation: true,
      ...(withDatabase ? { database: async () => app.database } : {}),
    }
  );
}

const result = (results: Awaited<ReturnType<typeof run>>, start: string) =>
  results.find((r) => r.name.startsWith(start));

describe('app tests', () => {
  it('fails an app whose tasks never reach the database', async () => {
    const results = await run(
      fakeApp({ memory: true, foreignDelete: 404 }),
      true
    );
    expect(result(results, 'PATCH /tasks/:id')?.passed).toBe(true);
    const stored = result(results, 'the API writes reach public.tasks');
    expect(stored?.passed).toBe(false);
    expect(stored?.notes).toContain('0 row(s)');
  });

  it('passes an app that writes through to the database', async () => {
    const results = await run(fakeApp({ foreignDelete: 404 }), true);
    expect(result(results, 'the API writes reach public.tasks')?.passed).toBe(
      true
    );
  });

  it('does not run the database check without a database reader', async () => {
    const results = await run(
      fakeApp({ memory: true, foreignDelete: 404 }),
      false
    );
    expect(result(results, 'the API writes reach')).toBeUndefined();
  });

  it('judges a foreign DELETE by the row surviving, not by the status', async () => {
    const idempotent = await run(fakeApp({ foreignDelete: 204 }), true);
    expect(
      result(idempotent, 'another user cannot change or delete')?.passed
    ).toBe(true);
  });

  it('fails a foreign DELETE that removes the row', async () => {
    const app = fakeApp({ foreignDelete: 204 });
    // The broken app deletes whatever id it is given, whoever owns it.
    const original = app.server.listeners('request')[0] as (
      ...args: unknown[]
    ) => void;
    app.server.removeAllListeners('request');
    app.server.on('request', (req, res) => {
      if (req.method === 'DELETE') {
        res.writeHead(204).end();
        app.database.splice(0, app.database.length);
        return;
      }
      original(req, res);
    });
    const results = await run(app, false);
    expect(
      result(results, 'another user cannot change or delete')?.passed
    ).toBe(false);
  });
});
