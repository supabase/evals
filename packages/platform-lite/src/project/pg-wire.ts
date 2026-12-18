import {
  createServer,
  connect,
  type AddressInfo,
  type Socket,
  type Server,
} from 'node:net';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import type { ProjectInstance } from './ProjectInstance.js';

/**
 * The platform's Postgres-wire surface — the "pooler".
 *
 * platform-lite exposes each project two ways, mirroring a real Supabase
 * project: an HTTP gateway (the Management API / PostgREST routes) and a
 * Postgres-wire endpoint. The HTTP surface covers `functions deploy` /
 * `secrets set`; database CLI workflows (`db push`, `db pull`, `migration
 * repair`) speak the wire protocol and connect here.
 *
 * Like Supavisor, this is a single listener shared by every project: the tenant
 * is taken from the connection's startup `user` (`postgres.<ref>`) and routed to
 * that project's PGlite. `@electric-sql/pglite-socket` does the actual protocol
 * bridging (one loopback server per project, lazily started; its query queue
 * respects PGlite's single-connection model). pglite-socket only frames the v3
 * StartupMessage, so this server also answers the `SSLRequest` / `GSSENCRequest`
 * probes libpq and Go's `pgx` send first (default `sslmode=prefer`) — otherwise
 * those clients hang.
 *
 * Upstreaming note: this lives in platform-lite, not `@supabase/lite`, because
 * supalite lists the Postgres wire protocol as a non-goal (LITE-121, the
 * wire-shim issue, was cancelled). `@supabase/lite` already exposes the raw
 * `PGlite` via `PgliteConnection.driver`; if it ever grows a first-party wire
 * server, only `backendServerFor` below would change.
 */
export type PgServerHandle = {
  /** Host the public endpoint is bound to. */
  host: string;
  /** TCP port the public endpoint is listening on. */
  port: number;
  /** Pooler-style connection string for a project, e.g. for seeding `.temp/pooler-url`. */
  connectionString: (
    ref: string,
    opts?: { password?: string; host?: string }
  ) => string;
  /** Number of backends started so far — one per distinct project routed to.
   * Concurrent connections to the same project must share a single backend, so
   * this counts projects, not connections. Introspection for tests/stats. */
  backendCount: () => number;
  /** Stop and drop a project's backend (e.g. when the project is unregistered). */
  evict: (ref: string) => Promise<void>;
  close: () => Promise<void>;
};

/** Resolve a project ref to its instance (typically `store.get`). */
export type ResolveProject = (ref: string) => ProjectInstance | undefined;

const SSL_REQUEST_CODE = 80877103;
const GSSENC_REQUEST_CODE = 80877104;
const PROTOCOL_VERSION_3 = 196608;

/**
 * Start the shared Postgres-wire listener. `resolve` maps a ref to a project;
 * `listRefs` enables the single-project convenience fallback (a plain
 * `user=postgres` with one project routes to it). Binds 127.0.0.1 by default;
 * pass `host: '0.0.0.0'` so a sandbox container can reach it via
 * host.docker.internal. An ephemeral port is allocated unless one is given.
 */
export async function startPgWireServer(
  resolve: ResolveProject,
  listRefs: () => string[],
  opts: {
    host?: string;
    port?: number;
    /** When set, clients must present a cleartext password this accepts for their project ref. */
    authenticate?: (ref: string, password: string) => boolean;
  } = {}
): Promise<PgServerHandle> {
  const host = opts.host ?? '127.0.0.1';
  // One loopback protocol server per project, created on first use. Keyed by the
  // in-flight *promise* (not the resolved value) so concurrent connections for
  // the same project — e.g. the several `db push` opens — share a single backend
  // rather than each racing to start a second PGLiteSocketServer on the same
  // PGlite (which would leak and break the single-connection query serialization).
  const backends = new Map<
    string,
    Promise<{ server: PGLiteSocketServer; port: number }>
  >();

  const backendFor = (
    project: ProjectInstance
  ): Promise<{ server: PGLiteSocketServer; port: number }> => {
    let pending = backends.get(project.ref);
    if (!pending) {
      pending = (async () => {
        const server = new PGLiteSocketServer({
          db: project.pglite,
          host: '127.0.0.1',
          port: 0,
          maxConnections: 100,
        });
        await server.start();
        const port = Number(server.getServerConn().match(/:(\d+)$/)?.[1]);
        return { server, port };
      })();
      // Evict a failed attempt so a later connection can retry instead of
      // inheriting the cached rejection forever.
      pending.catch(() => backends.delete(project.ref));
      backends.set(project.ref, pending);
    }
    return pending;
  };

  const backendPortFor = async (project: ProjectInstance): Promise<number> =>
    (await backendFor(project)).port;

  // PGlite is single-session, so prepared statements live in one namespace
  // shared by every wire connection to a project (and never expire). The
  // Supabase CLI's pgx driver re-uses fixed statement names (e.g. `lrupsc_1_0`),
  // resetting its counter on each new connection — so the *second* CLI
  // invocation's Parse collides with the first's leftover ("prepared statement
  // already exists", SQLSTATE 42P05), breaking `db push` / `migration repair`.
  // A real Postgres backend gives each connection its own session; we emulate
  // that by clearing the namespace when a new client session for a project
  // begins (no other connection live), so each invocation Parses from a clean
  // slate. Tracked per ref; only the 0->1 transition resets, so concurrent
  // connections within one invocation are left undisturbed.
  //
  // Caveat: `DEALLOCATE ALL` is global to the project's single PGlite session —
  // the same one the HTTP gateway (PostgREST / Management API SQL) uses. It only
  // affects named prepared statements (not unnamed/portals), and PGlite
  // serializes execs so it can't interleave mid-statement. That's safe for the
  // DB-only hosted evals this serves (no concurrent gateway traffic during a
  // linked `db push`); revisit if a project ever drives wire + HTTP at once.
  const activeByRef = new Map<string, number>();
  const session = {
    claim: async (project: ProjectInstance): Promise<void> => {
      const live = activeByRef.get(project.ref) ?? 0;
      activeByRef.set(project.ref, live + 1);
      if (live === 0) {
        try {
          await project.pglite.exec('DEALLOCATE ALL');
        } catch {
          // best effort — a fresh project has nothing to deallocate
        }
      }
    },
    release: (project: ProjectInstance): void => {
      const live = activeByRef.get(project.ref) ?? 0;
      if (live <= 1) activeByRef.delete(project.ref);
      else activeByRef.set(project.ref, live - 1);
    },
  };

  const stopBackend = async (
    pending: Promise<{ server: PGLiteSocketServer; port: number }>
  ): Promise<void> => {
    try {
      await (await pending).server.stop();
    } catch {
      // a backend that never started has nothing to stop
    }
  };

  const proxy = createServer((client) =>
    handleClient(
      client,
      resolve,
      listRefs,
      backendPortFor,
      session,
      opts.authenticate
    )
  );
  await listen(proxy, host, opts.port ?? 0);
  const port = (proxy.address() as AddressInfo).port;

  return {
    host,
    port,
    connectionString: (ref, o = {}) =>
      `postgresql://postgres.${ref}:${o.password ?? 'postgres'}@${o.host ?? host}:${port}/postgres`,
    backendCount: () => backends.size,
    evict: async (ref) => {
      const pending = backends.get(ref);
      if (!pending) return;
      backends.delete(ref);
      await stopBackend(pending);
    },
    close: async () => {
      await new Promise<void>((resolve) => proxy.close(() => resolve()));
      await Promise.all([...backends.values()].map(stopBackend));
      backends.clear();
    },
  };
}

/**
 * Per-connection: drain SSL/GSS probes (reply "N" — no encryption), read the
 * StartupMessage, route by tenant, then proxy the plaintext stream to the
 * matching project's backend. The client is paused while the backend connects so
 * no bytes are dropped between negotiation and the pipe.
 */
type WireSession = {
  claim: (project: ProjectInstance) => Promise<void>;
  release: (project: ProjectInstance) => void;
};

function handleClient(
  client: Socket,
  resolve: ResolveProject,
  listRefs: () => string[],
  backendPortFor: (project: ProjectInstance) => Promise<number>,
  session: WireSession,
  authenticate?: (ref: string, password: string) => boolean
): void {
  client.setNoDelay(true);
  let buf = Buffer.alloc(0);
  let handedOff = false;

  const onData = (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    while (!handedOff && buf.length >= 8) {
      const length = buf.readInt32BE(0);
      const code = buf.readInt32BE(4);

      if (
        length === 8 &&
        (code === SSL_REQUEST_CODE || code === GSSENC_REQUEST_CODE)
      ) {
        buf = buf.subarray(8);
        client.write(Buffer.from('N')); // refuse encryption; client continues in plaintext
        continue;
      }

      if (code !== PROTOCOL_VERSION_3) {
        // CancelRequest or an unsupported protocol — nothing useful to do.
        handedOff = true;
        client.end();
        return;
      }

      if (buf.length < length) return; // wait for the full StartupMessage before parsing

      handedOff = true;
      client.removeListener('data', onData);
      const startup = buf.subarray(0, length);
      const { ref, user } = resolveRef(startup, listRefs());
      const project = ref ? resolve(ref) : undefined;
      if (!project) {
        client.end(fatalError(`platform-lite: unknown project "${ref ?? ''}"`));
        return;
      }
      if (!authenticate) {
        void proxyToBackend(client, project, backendPortFor, buf, session);
        return;
      }
      void requirePassword(client, buf.subarray(length), (password) =>
        authenticate(project.ref, password)
      ).then((ok) => {
        if (!ok) {
          client.resume();
          client.end(
            fatalError(
              `password authentication failed for user "${user}"`,
              '28P01'
            )
          );
          return;
        }
        void proxyToBackend(client, project, backendPortFor, startup, session);
      });
      return;
    }
  };

  client.on('data', onData);
  client.on('error', () => client.destroy());
}

/**
 * Send AuthenticationCleartextPassword and read the client's PasswordMessage,
 * buffering partial reads. `pending` is any bytes already read past the
 * StartupMessage. Resolves false on a bad password or a closed connection.
 */
function requirePassword(
  client: Socket,
  pending: Buffer,
  accept: (password: string) => boolean
): Promise<boolean> {
  return new Promise((resolve) => {
    let buf = pending;
    const finish = (ok: boolean) => {
      client.removeListener('data', onData);
      client.removeListener('close', onClose);
      resolve(ok);
    };
    const onClose = () => finish(false);
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < 5) return;
      const length = buf.readInt32BE(1);
      if (buf.length < 1 + length) return;
      if (String.fromCharCode(buf[0]) !== 'p') return finish(false);
      const end = buf.indexOf(0, 5);
      const password = buf.toString('utf8', 5, end === -1 ? 1 + length : end);
      client.pause();
      finish(accept(password));
    };
    client.on('data', onData);
    client.on('close', onClose);
    const request = Buffer.alloc(9);
    request.write('R', 0, 'ascii');
    request.writeInt32BE(8, 1);
    request.writeInt32BE(3, 5);
    client.write(request);
    if (buf.length > 0) onData(Buffer.alloc(0));
  });
}

async function proxyToBackend(
  client: Socket,
  project: ProjectInstance,
  backendPortFor: (project: ProjectInstance) => Promise<number>,
  initial: Buffer,
  session: WireSession
): Promise<void> {
  client.pause();
  // Mark this client session live (resetting prepared statements if it's the
  // first), and release exactly once when the connection ends — whichever of
  // close/error fires first.
  await session.claim(project);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    session.release(project);
  };
  let backendPort: number;
  try {
    backendPort = await backendPortFor(project);
  } catch {
    release();
    client.destroy();
    return;
  }
  const backend = connect({ host: '127.0.0.1', port: backendPort }, () => {
    if (initial.length > 0) backend.write(initial);
    client.pipe(backend);
    backend.pipe(client);
    client.resume();
  });
  const kill = () => {
    release();
    client.destroy();
    backend.destroy();
  };
  backend.on('error', kill);
  client.on('error', kill);
  // Release on either side closing — whichever fires first wins (the `released`
  // guard makes the rest no-ops), so the ref-count can't leak if the backend
  // drops without the client emitting close/error.
  client.on('close', release);
  backend.on('close', release);
}

/**
 * Derive the target project ref from a v3 StartupMessage. Follows the Supavisor
 * tenant convention (`user = postgres.<ref>`); also accepts the ref in
 * `database` or a bare `user`, and falls back to the sole project when there's
 * exactly one (so a plain `postgres:postgres@host/postgres` works single-tenant).
 */
function resolveRef(
  startup: Buffer,
  refs: string[]
): { ref: string | undefined; user: string } {
  const params: Record<string, string> = {};
  let i = 8; // skip int32 length + int32 protocol version
  while (i < startup.length) {
    const keyEnd = startup.indexOf(0, i);
    if (keyEnd === -1 || keyEnd === i) break;
    const valStart = keyEnd + 1;
    const valEnd = startup.indexOf(0, valStart);
    if (valEnd === -1) break;
    params[startup.toString('utf8', i, keyEnd)] = startup.toString(
      'utf8',
      valStart,
      valEnd
    );
    i = valEnd + 1;
  }

  const user = params.user ?? '';
  const database = params.database ?? '';
  const pick = (): string | undefined => {
    if (user.includes('.')) return user.slice(user.indexOf('.') + 1);
    if (database && database !== 'postgres') return database;
    if (user && user !== 'postgres') return user;
    if (refs.length === 1) return refs[0];
    return undefined;
  };
  return { ref: pick(), user };
}

/** A FATAL ErrorResponse so a misrouted client sees a clean error, not a hang. */
function fatalError(message: string, code = '3D000'): Buffer {
  const fields = Buffer.from(`SFATAL\0C${code}\0M${message}\0\0`, 'utf8');
  const buf = Buffer.alloc(5 + fields.length);
  buf.write('E', 0, 'ascii');
  buf.writeInt32BE(4 + fields.length, 1);
  fields.copy(buf, 5);
  return buf;
}

function listen(server: Server, host: string, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, host, () => resolve());
  });
}
