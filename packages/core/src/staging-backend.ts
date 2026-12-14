import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import {
  createManagementApiClient,
  type ManagementApiClient,
} from '@supabase-evals/platform-lite';
import type {
  EdgeFunctionsInvokeInput,
  EdgeFunctionsInvokeResult,
} from './index.js';
import { isRecord } from './json.js';

export const STAGING_API_URL = 'https://api.supabase.green';
export const STAGING_PROJECT_HOST = 'supabase.red';
export const STAGING_PROJECT_PREFIX = 'evals-';
export const DEFAULT_STAGING_REGION = 'us-east-1';

const DEFAULT_POLL_INTERVAL_MS = 5_000;
const DEFAULT_READY_TIMEOUT_MS = 5 * 60_000;
const RETRY_BASE_BACKOFF_MS = 1_000;
const RETRY_MAX_BACKOFF_MS = 16_000;
const DELETE_BUDGET_MS = 60_000;
const CREATE_BUDGET_MS = 60_000;
const CREATE_ATTEMPTS = 3;
const MIN_REQUEST_TIMEOUT_MS = 5_000;
const LOOKUP_TIMEOUT_MS = 15_000;
const POLL_JITTER = 0.2;
const SWEEP_CONCURRENCY = 5;
const SIGNAL_CLEANUP_TIMEOUT_MS = 30_000;
const FORCE_EXIT_AFTER_MS = 2_000;
const INACTIVE_STATUSES = new Set(['GOING_DOWN', 'REMOVED']);
const TERMINAL_STATUSES = new Set(['INIT_FAILED', 'RESTORE_FAILED', 'REMOVED']);

/** Whether the staging token and org id are both set. */
export function isStagingConfigured(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return Boolean(
    env.SUPABASE_EVALS_STAGING_ACCESS_TOKEN && env.SUPABASE_EVALS_STAGING_ORG_ID
  );
}

function localRunId(): string {
  const digest = createHash('sha256')
    .update(hostname() + userInfo().username)
    .digest('hex');
  return `local-${digest.slice(0, 8)}`;
}

/** Prefix shared by every project name created for one run; local runs are scoped per host and user. */
export function stagingRunPrefix(runId?: string): string {
  const id = runId === undefined || runId === 'local' ? localRunId() : runId;
  return `${STAGING_PROJECT_PREFIX}${id}-`;
}

export interface BootStagingBackendOptions {
  projectSeedSql?: string;
  logsSeedJsonl?: string;
  functionsSeedDir?: string;
  accessToken: string;
  orgId: string;
  region?: string;
  runId?: string;
  fetch?: typeof globalThis.fetch;
  pollIntervalMs?: number;
  readyTimeoutMs?: number;
  deleteBudgetMs?: number;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}

/** A real Supabase staging project created for one eval run. */
export interface StagingBackend extends AsyncDisposable {
  ref: string;
  accessToken: string;
  dbPassword: string;
  mgmt: ManagementApiClient;
  query: (sql: string) => Promise<{ rows: Record<string, unknown>[] }>;
  invokeFunction: (
    input: EdgeFunctionsInvokeInput
  ) => Promise<EdgeFunctionsInvokeResult>;
  close: () => Promise<void>;
}

/** Finds a live project by its generated name; a failed lookup counts as not found. */
async function findProjectRefByName(
  mgmt: ManagementApiClient,
  name: string
): Promise<string | undefined> {
  try {
    const { response, data } = await mgmt.GET('/v1/projects', {
      parseAs: 'text',
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    if (!response.ok) return undefined;
    const body: unknown = JSON.parse(data ?? '[]');
    const match = (Array.isArray(body) ? body : []).find(
      (p) =>
        isRecord(p) &&
        p.name === name &&
        typeof p.ref === 'string' &&
        !INACTIVE_STATUSES.has(String(p.status ?? ''))
    );
    return isRecord(match) ? (match.ref as string) : undefined;
  } catch {
    return undefined;
  }
}

class StagingFatalError extends Error {}

const RETRYABLE_STATUSES = new Set([404, 408, 425, 429]);

function isRetryableStatus(status: number): boolean {
  return RETRYABLE_STATUSES.has(status) || status >= 500;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function sleepFor(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stderrLog(message: string): void {
  process.stderr.write(`${message}\n`);
}

function bodyText(body: unknown): string {
  if (body === undefined || body === null) return '';
  return typeof body === 'string' ? body : JSON.stringify(body);
}

function describeFailure(response: Response, body?: unknown): string {
  const text = bodyText(body);
  return `HTTP ${response.status}${text ? `: ${text.slice(0, 300)}` : ''}`;
}

function retryAfterMs(
  response: Response,
  now = Date.now()
): number | undefined {
  const header = response.headers.get('retry-after')?.trim();
  if (!header) return undefined;
  if (/^\d+$/.test(header)) return Number(header) * 1_000;
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - now) : undefined;
}

interface RetryPolicy<T, R> {
  accept: (value: T) => boolean;
  retryable: (response: Response) => boolean;
  maxAttempts: number;
  budgetMs: number;
  sleep: (ms: number) => Promise<void>;
  /** Looks for the effect of an attempt whose outcome is unknown (a 5xx or transport failure) before it is repeated. */
  recover?: () => Promise<R | undefined>;
}

interface RetryOutcome<T, R> {
  value?: T;
  recovered?: R;
  failure: string;
  attempts: number;
}

/** Per-request timeout that keeps the wall-clock budget, but never shorter than a sane minimum. */
function requestSignal(remainingMs: number, budgetMs: number): AbortSignal {
  return AbortSignal.timeout(
    Math.max(remainingMs, Math.min(MIN_REQUEST_TIMEOUT_MS, budgetMs))
  );
}

/** Retries a request with exponential backoff, honouring Retry-After; backoff plus time spent in requests counts against the budget. */
async function retrying<
  T extends { response: Response; error?: unknown },
  R = never,
>(
  call: (signal: AbortSignal) => Promise<T>,
  policy: RetryPolicy<T, R>
): Promise<RetryOutcome<T, R>> {
  let waited = 0;
  let inRequest = 0;
  for (let attempt = 1; ; attempt += 1) {
    let failure: string;
    let hint: number | undefined;
    let ambiguous = true;
    const requestStartedAt = Date.now();
    try {
      const value = await call(
        requestSignal(policy.budgetMs - waited - inRequest, policy.budgetMs)
      );
      if (policy.accept(value))
        return { value, failure: '', attempts: attempt };
      failure = describeFailure(value.response, value.error);
      if (!policy.retryable(value.response)) {
        return { failure, attempts: attempt };
      }
      ambiguous = value.response.status >= 500;
      hint = retryAfterMs(value.response);
    } catch (err) {
      failure = errorMessage(err);
    }
    inRequest += Date.now() - requestStartedAt;
    const backoff = Math.min(
      RETRY_BASE_BACKOFF_MS * 2 ** (attempt - 1),
      RETRY_MAX_BACKOFF_MS
    );
    const delay = Math.max(backoff, hint ?? 0);
    if (
      attempt >= policy.maxAttempts ||
      waited + inRequest + delay > policy.budgetMs
    ) {
      const recovered = ambiguous ? await policy.recover?.() : undefined;
      return { failure, attempts: attempt, recovered };
    }
    await policy.sleep(delay);
    waited += delay;
    if (ambiguous) {
      const recovered = await policy.recover?.();
      if (recovered !== undefined) {
        return { failure, attempts: attempt, recovered };
      }
    }
  }
}

function jittered(ms: number): number {
  return ms * (1 - POLL_JITTER + Math.random() * 2 * POLL_JITTER);
}

async function mapPool<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<void>
): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      await fn(items[next++] as T);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker)
  );
}

const liveProjects = new Map<string, () => Promise<void>>();
const pendingCreates = new Set<Promise<string | undefined>>();
let signalHandlers: Array<[NodeJS.Signals, () => void]> = [];
let shutdownStartedAt: number | undefined;

function installSignalHandlers(): void {
  if (signalHandlers.length > 0) return;
  for (const [signal, code] of [
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const) {
    const handler = () => {
      if (shutdownStartedAt !== undefined) {
        // A terminal Ctrl-C under pnpm arrives twice (process group plus pnpm's forward), so only a later signal forces exit.
        if (Date.now() - shutdownStartedAt >= FORCE_EXIT_AFTER_MS) {
          process.exit(code);
        }
        return;
      }
      shutdownStartedAt = Date.now();
      void deleteLiveProjects().finally(() => process.exit(code));
    };
    // Stays attached during cleanup: signal-exit (via execa) re-raises the signal once it is the last listener.
    process.on(signal, handler);
    signalHandlers.push([signal, handler]);
  }
}

async function deleteLiveProjects(): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, SIGNAL_CLEANUP_TIMEOUT_MS);
  });
  try {
    await Promise.race([
      (async () => {
        await Promise.allSettled([...pendingCreates]);
        await Promise.allSettled(
          [...liveProjects.values()].map((del) => del())
        );
      })(),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Clears the live-project registry and removes the signal handlers. */
export function resetStagingRegistryForTests(): void {
  liveProjects.clear();
  pendingCreates.clear();
  shutdownStartedAt = undefined;
  for (const [signal, handler] of signalHandlers) {
    process.removeListener(signal, handler);
  }
  signalHandlers = [];
}

/** Refs of staging projects this process still intends to delete. */
export function liveStagingProjectRefs(): string[] {
  return [...liveProjects.keys()];
}

function isAlreadyGone(response: Response, error: unknown): boolean {
  if (response.status === 404) return true;
  if (response.status !== 400 && response.status !== 409) return false;
  return /removed|removing|going down/i.test(bodyText(error));
}

/** Deletes a staging project within a one-minute wall-clock budget; a project already gone or being removed counts as deleted. */
export async function deleteStagingProject(
  mgmt: ManagementApiClient,
  ref: string,
  sleep: (ms: number) => Promise<void> = sleepFor,
  budgetMs = DELETE_BUDGET_MS
): Promise<void> {
  const { failure, attempts, value } = await retrying(
    (signal) =>
      mgmt.DELETE('/v1/projects/{ref}', {
        params: { path: { ref } },
        parseAs: 'text',
        signal,
      }),
    {
      accept: ({ response, error }) =>
        response.ok || isAlreadyGone(response, error),
      retryable: () => true,
      maxAttempts: Number.POSITIVE_INFINITY,
      budgetMs,
      sleep,
    }
  );
  if (!value) {
    throw new Error(
      `failed to delete staging project ${ref} after ${attempts} attempts: ${failure}`
    );
  }
}

/** Creates a fresh staging project, waits for it to accept queries, and seeds it. */
export async function bootStagingBackend(
  opts: BootStagingBackendOptions
): Promise<StagingBackend> {
  if (opts.logsSeedJsonl || opts.functionsSeedDir) {
    throw new Error(
      'hostedProject: staging only supports remote/project.sql; remove remote/logs.jsonl and remote/functions from the eval'
    );
  }

  const log = opts.log ?? stderrLog;
  const sleep = opts.sleep ?? sleepFor;
  const pollIntervalMs = opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const readyTimeoutMs = opts.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
  const doFetch = opts.fetch;
  const mgmt = createManagementApiClient(
    STAGING_API_URL,
    opts.accessToken,
    doFetch
  );
  const dbPassword = randomBytes(24).toString('hex');
  const name = `${stagingRunPrefix(opts.runId)}${randomBytes(4).toString('hex')}`;

  const makeClose = (ref: string) => {
    let closing: Promise<void> | undefined;
    return () =>
      (closing ??= (async () => {
        const deleteStartedAt = Date.now();
        try {
          await deleteStagingProject(mgmt, ref, sleep, opts.deleteBudgetMs);
          log(
            `[staging] project ${ref} deleted in ${Date.now() - deleteStartedAt}ms`
          );
        } catch (err) {
          log(
            `[staging] warning: ${errorMessage(err)}; the sweeper will retry`
          );
        } finally {
          liveProjects.delete(ref);
        }
      })());
  };

  installSignalHandlers();
  const startedAt = Date.now();
  const creating = (async () => {
    const { value, failure, recovered } = await retrying(
      (signal) =>
        mgmt.POST('/v1/projects', {
          body: {
            name,
            organization_slug: opts.orgId,
            db_pass: dbPassword,
            region: (opts.region ?? DEFAULT_STAGING_REGION) as 'us-east-1',
          },
          parseAs: 'text',
          signal,
        }),
      {
        accept: ({ response }) => response.ok,
        retryable: ({ status }) => status === 429 || status >= 500,
        maxAttempts: CREATE_ATTEMPTS,
        budgetMs: CREATE_BUDGET_MS,
        sleep,
        recover: async () => {
          const ref = await findProjectRefByName(mgmt, name);
          if (ref)
            log(`[staging] adopted project ${ref} created by a lost response`);
          return ref;
        },
      }
    );
    if (!value && !recovered) {
      throw new Error(`failed to create staging project ${name}: ${failure}`);
    }
    const created =
      recovered ?? (JSON.parse(value?.data ?? '{}') as { ref?: string }).ref;
    if (!created) {
      throw new Error(
        `staging project create for ${name} returned no ref; the sweeper will reclaim it by name`
      );
    }
    const closeProject = makeClose(created);
    liveProjects.set(created, closeProject);
    return { ref: created, close: closeProject };
  })();
  const tracked: Promise<string | undefined> = creating
    .then(
      ({ ref: created }) => created,
      () => undefined
    )
    .finally(() => {
      pendingCreates.delete(tracked);
    });
  pendingCreates.add(tracked);
  const { ref, close } = await creating;
  const createdAt = Date.now();

  const runQuery = async (
    sql: string,
    signal?: AbortSignal
  ): Promise<{ response: Response; text: string }> => {
    const { response, data, error } = await mgmt.POST(
      '/v1/projects/{ref}/database/query',
      {
        params: { path: { ref } },
        body: { query: sql },
        parseAs: 'text',
        signal,
      }
    );
    return { response, text: bodyText(data ?? error) };
  };

  try {
    const deadline = createdAt + readyTimeoutMs;
    const pollUntil = async (
      what: string,
      attempt: (signal: AbortSignal) => Promise<boolean>
    ): Promise<void> => {
      let lastError = '';
      for (;;) {
        try {
          if (
            await attempt(requestSignal(deadline - Date.now(), readyTimeoutMs))
          ) {
            return;
          }
        } catch (err) {
          if (err instanceof StagingFatalError) throw err;
          lastError = errorMessage(err);
        }
        if (Date.now() + pollIntervalMs > deadline) {
          throw new Error(
            `staging project ${ref} not ${what} within ${readyTimeoutMs}ms${lastError ? ` (last error: ${lastError})` : ''}`
          );
        }
        await sleep(jittered(pollIntervalMs));
      }
    };

    await pollUntil('healthy', async (signal) => {
      const { response, data, error } = await mgmt.GET('/v1/projects/{ref}', {
        params: { path: { ref } },
        parseAs: 'text',
        signal,
      });
      if (!response.ok) {
        const failure = describeFailure(response, error);
        if (isRetryableStatus(response.status)) throw new Error(failure);
        throw new StagingFatalError(
          `staging project ${ref} status check failed: ${failure}`
        );
      }
      const status = (JSON.parse(data ?? '{}') as { status?: string }).status;
      if (status && TERMINAL_STATUSES.has(status)) {
        throw new StagingFatalError(
          `staging project ${ref} entered terminal status ${status}`
        );
      }
      return status === 'ACTIVE_HEALTHY';
    });
    const healthyAt = Date.now();

    await pollUntil('accepting queries', async (signal) => {
      const { response, text } = await runQuery('select 1', signal);
      if (response.ok) return true;
      const failure = describeFailure(response, text);
      if (isRetryableStatus(response.status)) throw new Error(failure);
      throw new StagingFatalError(
        `staging project ${ref} readiness query failed: ${failure}`
      );
    });
    const queryReadyAt = Date.now();

    if (opts.projectSeedSql && existsSync(opts.projectSeedSql)) {
      const { response, text } = await runQuery(
        readFileSync(opts.projectSeedSql, 'utf8')
      );
      if (!response.ok) {
        throw new Error(
          `failed to seed staging project ${ref}: ${describeFailure(response, text)}`
        );
      }
    }
    const seededAt = Date.now();

    log(
      `[staging] project ${ref} ready: create=${createdAt - startedAt}ms healthy=${healthyAt - createdAt}ms query-ready=${queryReadyAt - healthyAt}ms seeded=${seededAt - queryReadyAt}ms`
    );
  } catch (err) {
    await close();
    throw err;
  }

  let serviceRoleKey: string | undefined;
  const getServiceRoleKey = async (): Promise<string> => {
    if (serviceRoleKey) return serviceRoleKey;
    const { response, data, error } = await mgmt.GET(
      '/v1/projects/{ref}/api-keys',
      {
        params: { path: { ref }, query: { reveal: true } },
        parseAs: 'text',
      }
    );
    if (!response.ok) {
      throw new Error(
        `failed to read staging api keys: ${describeFailure(response, error)}`
      );
    }
    const keys = JSON.parse(data ?? '[]') as Array<{
      name?: string;
      type?: string | null;
      api_key?: string | null;
    }>;
    const key =
      keys.find((k) => k.name === 'service_role') ??
      keys.find((k) => k.type === 'secret');
    if (!key?.api_key) {
      throw new Error(`staging project ${ref} has no revealable service key`);
    }
    serviceRoleKey = key.api_key;
    return serviceRoleKey;
  };

  return {
    ref,
    accessToken: opts.accessToken,
    dbPassword,
    mgmt,
    query: async (sql) => {
      const { response, text } = await runQuery(sql);
      if (!response.ok) {
        throw new Error(
          `staging query failed: HTTP ${response.status}: ${text.slice(0, 300)}`
        );
      }
      const body: unknown = text ? JSON.parse(text) : [];
      return { rows: Array.isArray(body) ? body.filter(isRecord) : [] };
    },
    invokeFunction: async (input) => {
      try {
        const key = await getServiceRoleKey();
        const headers = new Headers(input.headers ?? {});
        if (!headers.has('authorization')) {
          headers.set('authorization', `Bearer ${key}`);
        }
        if (!headers.has('apikey')) headers.set('apikey', key);
        const method = (input.method ?? 'POST').toUpperCase();
        const hasBody =
          input.body !== undefined && method !== 'GET' && method !== 'HEAD';
        const body =
          typeof input.body === 'string'
            ? input.body
            : JSON.stringify(input.body);
        if (hasBody && !headers.has('content-type')) {
          headers.set('content-type', 'application/json');
        }
        const response = await (doFetch ?? fetch)(
          `https://${ref}.${STAGING_PROJECT_HOST}/functions/v1/${input.name}${input.path ?? ''}`,
          {
            method,
            headers,
            body: hasBody ? body : undefined,
          }
        );
        return {
          type: 'response',
          status: response.status,
          headers: Object.fromEntries(response.headers.entries()),
          body: await response.text(),
          outboundBearerTokens: [],
        };
      } catch (err) {
        return { type: 'error', error: errorMessage(err) };
      }
    },
    close,
    [Symbol.asyncDispose]: close,
  };
}

/** A project row from `GET /v1/projects`, reduced to what the sweeper reads. */
export interface StagingProjectSummary {
  ref: string;
  name: string;
  status?: string;
  organization_id?: string;
  organization_slug?: string;
  created_at?: string;
}

export interface StagingSelection {
  orgId: string;
  runId?: string;
  olderThanMinutes?: number;
  now?: Date;
}

function isInOrg(project: StagingProjectSummary, orgId: string): boolean {
  return (
    (project.organization_id === orgId ||
      project.organization_slug === orgId) &&
    !INACTIVE_STATUSES.has(project.status ?? '')
  );
}

function isOlderThan(
  project: StagingProjectSummary,
  olderThanMinutes: number | undefined,
  now: Date
): boolean {
  if (olderThanMinutes === undefined || !project.created_at) return false;
  const createdMs = Date.parse(project.created_at);
  return (
    Number.isFinite(createdMs) &&
    now.getTime() - createdMs > olderThanMinutes * 60_000
  );
}

/** Picks the live eval-created projects in the org that match a run id or exceed an age. */
export function selectStagingProjects(
  projects: readonly StagingProjectSummary[],
  { orgId, runId, olderThanMinutes, now = new Date() }: StagingSelection
): StagingProjectSummary[] {
  return projects.filter((project) => {
    if (!isInOrg(project, orgId)) return false;
    if (!project.name.startsWith(STAGING_PROJECT_PREFIX)) return false;
    if (
      runId !== undefined &&
      project.name.startsWith(stagingRunPrefix(runId))
    ) {
      return true;
    }
    return isOlderThan(project, olderThanMinutes, now);
  });
}

/** Picks the old projects in the org that lack the eval prefix and so are never deleted. */
export function selectUnmanagedStagingProjects(
  projects: readonly StagingProjectSummary[],
  { orgId, olderThanMinutes, now = new Date() }: StagingSelection
): StagingProjectSummary[] {
  return projects.filter(
    (project) =>
      isInOrg(project, orgId) &&
      !project.name.startsWith(STAGING_PROJECT_PREFIX) &&
      isOlderThan(project, olderThanMinutes, now)
  );
}

export interface SweepStagingOptions extends StagingSelection {
  accessToken: string;
  fetch?: typeof globalThis.fetch;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
}

async function listOrgProjects(
  opts: SweepStagingOptions
): Promise<StagingProjectSummary[]> {
  const mgmt = createManagementApiClient(
    STAGING_API_URL,
    opts.accessToken,
    opts.fetch
  );
  const { response, data, error } = await mgmt.GET('/v1/projects', {
    parseAs: 'text',
  });
  if (!response.ok) {
    throw new Error(
      `failed to list staging projects: ${describeFailure(response, error)}`
    );
  }
  const body: unknown = JSON.parse(data ?? '[]');
  return (Array.isArray(body) ? body : []).filter(
    (p): p is StagingProjectSummary =>
      isRecord(p) && typeof p.ref === 'string' && typeof p.name === 'string'
  );
}

/** Lists the eval-created staging projects that match the selection. */
export async function listStaleStagingProjects(
  opts: SweepStagingOptions
): Promise<StagingProjectSummary[]> {
  return selectStagingProjects(await listOrgProjects(opts), opts);
}

/** Deletes the eval-created staging projects that match the selection and warns about old unprefixed ones. */
export async function sweepStagingProjects(opts: SweepStagingOptions): Promise<{
  deleted: string[];
  failed: { ref: string; error: string }[];
  unmanaged: StagingProjectSummary[];
}> {
  const log = opts.log ?? stderrLog;
  const now = opts.now ?? new Date();
  const projects = await listOrgProjects(opts);
  const selected = selectStagingProjects(projects, { ...opts, now });
  const unmanaged = selectUnmanagedStagingProjects(projects, { ...opts, now });
  for (const project of unmanaged) {
    const ageMinutes = Math.round(
      (now.getTime() - Date.parse(project.created_at as string)) / 60_000
    );
    log(
      `[sweep:staging] warning: unmanaged project ${project.name} (${project.ref}) is ${ageMinutes}m old and lacks the ${STAGING_PROJECT_PREFIX} prefix; not deleting`
    );
  }

  const mgmt = createManagementApiClient(
    STAGING_API_URL,
    opts.accessToken,
    opts.fetch
  );
  const deleted: string[] = [];
  const failed: { ref: string; error: string }[] = [];
  await mapPool(selected, SWEEP_CONCURRENCY, async ({ ref }) => {
    try {
      await deleteStagingProject(mgmt, ref, opts.sleep);
      deleted.push(ref);
    } catch (err) {
      failed.push({ ref, error: errorMessage(err) });
    }
  });
  return { deleted, failed, unmanaged };
}
