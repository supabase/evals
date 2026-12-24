import { Hono } from 'hono';
import { createProjectStore, type ProjectStore } from './project-store.js';
import { ProjectInstance } from './project/ProjectInstance.js';
import { loadSeedDir } from './seed.js';
import { createAccountRoutes } from './management-api/account.js';
import { createDatabaseRoutes } from './management-api/database.js';
import { createFunctionsRoutes } from './management-api/functions.js';
import { createSecretsRoutes } from './management-api/secrets.js';
import { createDebuggingRoutes } from './management-api/debugging.js';
import { createDevelopmentRoutes } from './management-api/development.js';
import { createOpenApiRoutes } from './management-api/openapi.js';
import { createFeedbackProject, type FeedbackProject } from './feedback.js';
import { listen } from './listen.js';
import type { ListenOptions } from './listen.js';
import { startPgWireServer, type PgServerHandle } from './project/pg-wire.js';
import {
  registerSharedPgProject,
  type SharedPgOptions,
  type SharedPgRegistration,
} from './project/shared-pg.js';
import type { AppOptions } from './types.js';

export interface ServerHandle extends AsyncDisposable {
  readonly url: string;
  dispose(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}

export type { PgServerHandle, SharedPgOptions, SharedPgRegistration };

export interface PlatformHandle extends AsyncDisposable {
  readonly app: Hono;
  getProject(ref: string): ProjectInstance | undefined;
  refs(): string[];
  /** Start the HTTP gateway (Management API / data-API routes). */
  listen(options?: ListenOptions): Promise<ServerHandle>;
  /**
   * Start the Postgres-wire endpoint (the "pooler") for DB CLI workflows.
   * A single listener serves every project, routing by the connection's
   * tenant (`user = postgres.<ref>`). Returned handle must be closed by the
   * caller, like `listen()`.
   */
  listenPg(options?: ListenOptions): Promise<PgServerHandle>;
  /**
   * Register a project on the process-wide Postgres listener (default port
   * 5432) that routes `postgres.<ref>` to it, authenticated by `password`.
   * Closed by the returned handle or by `dispose()`.
   */
  attachSharedPg(
    ref: string,
    options: SharedPgOptions
  ): Promise<SharedPgRegistration>;
  dispose(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}

async function build(options: AppOptions): Promise<{
  app: Hono;
  store: ProjectStore;
  feedback: FeedbackProject;
}> {
  const { accessToken, projects = [], seedDir } = options;

  const store = createProjectStore();
  // Kept out of the store so agents don't see it as one of their projects.
  const feedback = createFeedbackProject();

  const seeds = [...projects];
  if (seedDir) {
    const dirSeeds = await loadSeedDir(seedDir);
    seeds.push(...dirSeeds);
  }

  for (const seed of seeds) {
    const ref = seed.ref ?? generateRef();
    const name = seed.name ?? ref;
    const instance = new ProjectInstance(ref, name, 'default-org');
    await instance.init(seed.sql, seed.logs, seed.functions, seed.pgvector);
    store.set(ref, instance);
  }

  const app = new Hono();

  const routeBundles = [
    createAccountRoutes(store, options.organizationPlan),
    createDatabaseRoutes(store),
    createFunctionsRoutes(store),
    createSecretsRoutes(store),
    createDebuggingRoutes(store),
    createDevelopmentRoutes(store),
  ];

  app.route('/', createOpenApiRoutes());
  // Mounted before the auth guard because the MCP server sends a publishable key.
  app.mount('/feedback', feedback.fetch);

  if (accessToken !== undefined) {
    app.use('*', async (c, next) => {
      const authHeader = c.req.header('Authorization');
      const token = authHeader?.startsWith('Bearer ')
        ? authHeader.slice(7)
        : authHeader;
      if (token !== accessToken) {
        return c.json({ message: 'Unauthorized' }, 401);
      }
      await next();
    });
  }

  for (const routes of routeBundles) {
    app.route('/', routes.app);
  }

  return { app, store, feedback };
}

export async function createPlatform(
  options: AppOptions = {}
): Promise<PlatformHandle> {
  const { app, store, feedback } = await build(options);

  // Track open pg-wire listeners so dispose() tears them down too. They must be
  // closed before the projects, since each holds a backend bridged to a
  // project's PGlite.
  const pgServers = new Set<PgServerHandle>();

  const sharedPg = new Set<SharedPgRegistration>();

  const dispose = async () => {
    await Promise.all([...sharedPg].map((r) => r.close()));
    await Promise.all([...pgServers].map((s) => s.close()));
    await Promise.all([...store.values()].map((p) => p.close()));
    await feedback.close();
  };

  return {
    app,
    getProject: (ref) => store.get(ref),
    refs: () => [...store.keys()],
    listen: async (options) => {
      const { port, hostname, close } = await listen(app, options);
      const urlHost = hostname === '0.0.0.0' ? 'localhost' : hostname;
      const url = `http://${urlHost}:${port}`;
      const serverDispose = async () => {
        close();
      };
      return {
        url,
        dispose: serverDispose,
        [Symbol.asyncDispose]: serverDispose,
      };
    },
    listenPg: async (options) => {
      const handle = await startPgWireServer(
        (ref) => store.get(ref),
        () => [...store.keys()],
        { host: options?.hostname, port: options?.port }
      );
      pgServers.add(handle);
      // De-register on explicit close so dispose() doesn't double-close it.
      return {
        ...handle,
        close: async () => {
          pgServers.delete(handle);
          await handle.close();
        },
      };
    },
    attachSharedPg: async (ref, options) => {
      const project = store.get(ref);
      if (!project) throw new Error(`platform-lite: unknown project "${ref}"`);
      const registration = await registerSharedPgProject(project, options);
      const tracked: SharedPgRegistration = {
        ...registration,
        close: async () => {
          sharedPg.delete(tracked);
          await registration.close();
        },
      };
      sharedPg.add(tracked);
      return tracked;
    },
    dispose,
    [Symbol.asyncDispose]: dispose,
  };
}

function generateRef(): string {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 20);
}
