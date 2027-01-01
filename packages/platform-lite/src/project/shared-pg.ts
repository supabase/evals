import { startPgWireServer, type PgServerHandle } from './pg-wire.js';
import type { ProjectInstance } from './ProjectInstance.js';

export const SHARED_PG_PORT = 5432;

export type SharedPgOptions = {
  host?: string;
  port?: number;
  password: string;
};

export type SharedPgRegistration = {
  host: string;
  port: number;
  connectionString: (opts?: { host?: string }) => string;
  close: () => Promise<void>;
};

type Listener = {
  host: string;
  requestedPort: number;
  pending: Promise<PgServerHandle>;
};

const registry = new Map<
  string,
  { project: ProjectInstance; password: string }
>();
let listener: Listener | undefined;
let stopping: Promise<void> = Promise.resolve();

/**
 * Route `postgres.<ref>` connections on one process-wide Postgres-wire listener
 * to this project, authenticated by `password`; the listener lives while any
 * registration is open.
 */
export async function registerSharedPgProject(
  project: ProjectInstance,
  opts: SharedPgOptions
): Promise<SharedPgRegistration> {
  const host = opts.host ?? '127.0.0.1';
  const requestedPort = opts.port ?? SHARED_PG_PORT;
  const { ref } = project;
  if (registry.has(ref)) {
    throw new Error(`platform-lite: project "${ref}" is already registered`);
  }

  if (
    listener &&
    (listener.host !== host || listener.requestedPort !== requestedPort)
  ) {
    throw new Error(
      `platform-lite: the shared Postgres listener is already running on ${listener.host}:${listener.requestedPort}; cannot also bind ${host}:${requestedPort}`
    );
  }

  registry.set(ref, { project, password: opts.password });
  let handle: PgServerHandle;
  try {
    handle = await ensureListener(host, requestedPort);
  } catch (err) {
    registry.delete(ref);
    throw err;
  }

  let closed = false;
  return {
    host: handle.host,
    port: handle.port,
    connectionString: (o = {}) =>
      handle.connectionString(ref, {
        password: opts.password,
        host: o.host,
      }),
    close: async () => {
      if (closed) return;
      closed = true;
      registry.delete(ref);
      await handle.evict(ref);
      if (registry.size === 0) await stopListener();
    },
  };
}

function ensureListener(host: string, port: number): Promise<PgServerHandle> {
  if (listener) return listener.pending;
  const entry: Listener = {
    host,
    requestedPort: port,
    pending: stopping
      .then(() =>
        startPgWireServer(
          (ref) => registry.get(ref)?.project,
          () => [],
          {
            host,
            port,
            authenticate: (ref, password) =>
              registry.get(ref)?.password === password,
          }
        )
      )
      .catch((err: NodeJS.ErrnoException) => {
        if (listener === entry) listener = undefined;
        if (err.code === 'EADDRINUSE') {
          throw new Error(
            `platform-lite: port ${port} on ${host} is already in use. Hosted database evals need it: the Supabase CLI always dials the pooler on 5432. Stop whatever holds it (a local Postgres or a CI Postgres service) and retry.`
          );
        }
        throw err;
      }),
  };
  listener = entry;
  return entry.pending;
}

async function stopListener(): Promise<void> {
  const current = listener;
  if (!current) return;
  listener = undefined;
  stopping = current.pending.then((handle) => handle.close()).catch(() => {});
  await stopping;
}
