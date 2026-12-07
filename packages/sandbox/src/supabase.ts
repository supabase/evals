/**
 * Supabase CLI sandbox setup, adapted from supabase/agent-eval.
 *
 * The cached image holds shared system packages. Each local-stack session
 * installs its CLI and configures the Docker socket, workspace, and services.
 *
 * Networking: the sandbox runs with host networking (see local-stack-runtime)
 * and the host Docker socket mounted, so `supabase start` spawns sibling
 * containers whose published ports land on the shared host loopback — exactly
 * the 127.0.0.1:<port> the CLI health-checks. No loopback redirection is
 * needed.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CommandResult } from '@supabase-evals/core';
import {
  HARNESS_CALL_ENV,
  installCallLogger,
  withCallLogging,
} from './call-log.js';
import { cliBuildBinaries } from './cli-build.js';
import {
  SANDBOX_CONTAINER_LABEL,
  assertAgentResolves,
  dockerCli,
  type DockerSandbox,
} from './docker-sandbox.js';
import {
  seedByStatement,
  type LifecycleContext,
  type LifecycleFactory,
  type LocalStackLifecycle,
} from './lifecycle.js';
import { SKILLS_CLI_VERSION } from './skills.js';
import { ALL_SUPABASE_SERVICES, type SupabaseService } from './types.js';

export const SUPABASE_CLI_VERSION = '2.117.0';

const SANDBOX_IMAGE_REPOSITORY = 'supabase-evals-sandbox';

/**
 * Backoff schedule for the registry-touching steps: the sandbox image build
 * (pulls `node:22-slim`) and `supabase start` (pulls the stack's service
 * images). Docker Hub intermittently answers 5xx/429 — a 502 blip once took
 * out ~130 CI matrix jobs, and a wide eval fan-out can exhaust the
 * runners' shared anonymous pull quota (`toomanyrequests`) all by itself. A
 * short outage should cost a delay, not the run. Every failure is retried —
 * the transient registry-error strings come from BuildKit/containerd/daemon
 * internals with no stable taxonomy to match against, and a deterministic
 * failure (broken Dockerfile, bad config) merely wastes the ~95s schedule
 * before failing with the original error.
 */
const REGISTRY_RETRY_DELAYS_MS = [5_000, 30_000, 60_000];

/**
 * Run a failure-prone step to completion, retrying failed attempts on
 * {@link REGISTRY_RETRY_DELAYS_MS} and returning the first ok result. On the
 * final failure the call site's `buildError` is thrown, preserving each
 * step's established error shape. `beforeRetry` runs between attempts for
 * steps that must reset partial state first.
 *
 * The name is deliberately generic: the schedule was sized for transient
 * registry errors, but the helper retries *every* non-ok result, not just
 * registry ones. A caller that can distinguish a terminal failure it should
 * not keep re-running (e.g. a local-stack timeout, not a Docker Hub blip)
 * passes `isTerminal` to bail out immediately instead of burning the whole
 * backoff schedule on it.
 */
async function withTransientRetries<R extends { ok: boolean }>(
  label: string,
  run: () => Promise<R>,
  options: {
    buildError: (result: R) => Error;
    beforeRetry?: () => Promise<void>;
    isTerminal?: (result: R) => boolean;
  }
): Promise<R> {
  for (let attempt = 0; ; attempt++) {
    const result = await run();
    if (result.ok) return result;

    const delayMs = REGISTRY_RETRY_DELAYS_MS[attempt];
    if (delayMs === undefined || options.isTerminal?.(result)) {
      throw options.buildError(result);
    }
    console.warn(
      `[sandbox] ${label} failed ` +
        `(attempt ${attempt + 1}/${REGISTRY_RETRY_DELAYS_MS.length + 1}), ` +
        `retrying in ${delayMs / 1000}s`
    );
    // Count `beforeRetry` against the backoff so the "retrying in Ns" above
    // holds regardless of how long the reset (e.g. `supabase stop`) takes:
    // the next attempt starts ~delayMs after this failure, not delayMs after
    // the reset finishes.
    const readyAt = Date.now() + delayMs;
    await options.beforeRetry?.();
    const remainingMs = readyAt - Date.now();
    if (remainingMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, remainingMs));
    }
  }
}

/** The sandbox image definition lives in an actual Dockerfile for editability. */
export const SANDBOX_DOCKERFILE_PATH = fileURLToPath(
  new URL('../Dockerfile', import.meta.url)
);

/**
 * Build (or reuse) the sandbox image for a CLI version and return its tag.
 * The Dockerfile is piped to `docker build -` (stdin, no build context), and
 * the layer cache makes repeat calls effectively free.
 */
export async function ensureSupabaseSandboxImage(): Promise<string> {
  // Hashing the Dockerfile into the tag makes an edit rebuild the image.
  const dockerfile = readFileSync(SANDBOX_DOCKERFILE_PATH, 'utf8');
  const dockerfileHash = createHash('sha256')
    .update(dockerfile)
    .digest('hex')
    .slice(0, 12);
  const tag = `${SANDBOX_IMAGE_REPOSITORY}:base-skills-${SKILLS_CLI_VERSION}-${dockerfileHash}`;
  const existing = await dockerCli(['image', 'inspect', tag]);
  if (existing.ok) return tag;

  await withTransientRetries(
    `build ${tag}`,
    () =>
      dockerCli(
        [
          'build',
          '--build-arg',
          `SKILLS_CLI_VERSION=${SKILLS_CLI_VERSION}`,
          '--tag',
          tag,
          '-',
        ],
        { input: dockerfile }
      ),
    {
      buildError: (build) =>
        new Error(`failed to build sandbox image ${tag}: ${build.stderr}`),
    }
  );
  return tag;
}

/**
 * The sandbox image with agent CLIs (`pkg@version` specs) installed into the
 * sandbox user's global npm prefix, built once and cached by tag. A runner
 * whose pinned version is already there skips its own install.
 */
export async function ensureAgentSandboxImage(
  agentClis: readonly string[]
): Promise<string> {
  const base = await ensureSupabaseSandboxImage();
  if (agentClis.length === 0) return base;
  const specs = [...agentClis].sort();
  const dockerfile = `FROM ${base}\nRUN npm install -g ${specs.join(' ')}\n`;
  const hash = createHash('sha256')
    .update(dockerfile)
    .digest('hex')
    .slice(0, 12);
  const tag = `${SANDBOX_IMAGE_REPOSITORY}:agents-${hash}`;
  if ((await dockerCli(['image', 'inspect', tag])).ok) return tag;
  await withTransientRetries(
    `build ${tag}`,
    () =>
      dockerCli(['build', '--tag', tag, '-'], {
        input: dockerfile,
        timeoutMs: 900_000,
      }),
    {
      buildError: (build) =>
        new Error(
          `failed to build agent sandbox image ${tag}: ${build.stderr}`
        ),
    }
  );
  return tag;
}

/**
 * Install the CLI during local-stack setup and return the installed version.
 * Use the official release package unless a source build was selected.
 */
export async function installSupabaseCli(
  sandbox: DockerSandbox,
  cliVersion: string = SUPABASE_CLI_VERSION,
  cliBuildPath?: string
): Promise<string> {
  if (cliBuildPath) {
    try {
      const binaries = cliBuildBinaries(cliBuildPath);
      for (const binary of binaries) {
        await sandbox.copyFileToContainer(
          join(cliBuildPath, binary),
          `/tmp/${binary}`
        );
      }

      const staged = binaries.map((binary) => `/tmp/${binary}`).join(' ');
      const result = await sandbox.runShellAsRoot(`
        install -m 0755 ${staged} /usr/bin/ &&
        rm ${staged} &&
        ${binaries.includes('supabase-go') ? '/usr/bin/supabase-go --help >/dev/null &&' : ''}
        /usr/bin/supabase --version
      `);

      const version = result.stdout.trim();
      if (!result.ok || !version) {
        throw new Error(
          result.stderr || 'supabase --version returned no output'
        );
      }
      return version;
    } catch (cause) {
      throw new Error(
        `Cannot install CLI build at ${cliBuildPath}. Run pnpm build:cli from the evals repo root (see CONTRIBUTING.md).`,
        { cause }
      );
    }
  }

  await runOrThrow(
    sandbox,
    `ARCH="$(dpkg --print-architecture)" && ` +
      `curl -fsSL "https://github.com/supabase/cli/releases/download/v${cliVersion}/supabase_${cliVersion}_linux_$ARCH.deb" -o /tmp/supabase.deb && ` +
      `dpkg -i /tmp/supabase.deb && rm /tmp/supabase.deb`,
    'install the Supabase CLI',
    { asRoot: true }
  );
  return cliVersion;
}

export interface SetupSupabaseSandboxOptions {
  /** Supabase CLI version to install into the sandbox (pinned default). */
  cliVersion?: string;
  cliBuildPath?: string;
  /**
   * Skip installing the real Supabase CLI, for scenarios whose prompt has the
   * agent install it itself. Also skips the CLI shim (there's no real binary
   * to resolve and wrap yet), so service exclusion isn't enforced — pair with
   * an eval that omits `services` (full stack) or accepts that limitation.
   */
  skipCliInstall?: boolean;
  /**
   * Local-stack services this session needs; every other service is excluded
   * from `supabase start` to keep boots fast. Omitted means the full stack.
   */
  includeServices?: readonly string[];
  /** Host directory whose contents seed the sandbox workspace. */
  localDir?: string;
  /**
   * Whether the local stack should already be running when the agent starts
   * (default true): the workspace must then contain supabase/config.toml and
   * `supabase start` runs with the exclude flag appended directly. When
   * false, starting the project is the agent's job, so the exclusion is
   * installed as a CLI wrapper instead — the only seam into commands the
   * agent types.
   */
  projectRunning?: boolean;
  /**
   * Link the CLI to a mocked hosted project (platform-lite) reachable on the
   * host at this port via host.docker.internal. When set, a CLI profile,
   * access token, and project ref are seeded so `supabase functions deploy` /
   * `secrets set` reach platform-lite.
   */
  hosted?: { port: number; pgPort?: number; ref: string; accessToken: string };
  /** Hooks for every harness-side CLI call; defaults to {@link defaultLifecycle}. */
  lifecycle?: LocalStackLifecycle;
  /**
   * Log every CLI call to the call log, tagged with this arm. The wrapper is
   * then installed right after the CLI, so the harness's own calls are logged
   * too.
   */
  callLog?: { armId: string };
  /**
   * SQL applied through `lifecycle.seed` after `start`. The stack is started
   * for it even when `projectRunning` is false, then stopped again.
   */
  seedSql?: string;
}

/** Workspace-relative path of the seeded CLI profile. */
const EVAL_PROFILE_PATH = '.supabase-eval-profile.yaml';

/** Workspace-relative path `supabase link` writes the project ref to. */
const PROJECT_REF_PATH = 'supabase/.temp/project-ref';

/**
 * Workspace-relative `.temp` files `supabase link` caches and the linked DB
 * commands read. `pooler-url` is the connection string `db push`/`db pull`/
 * `migration repair` dial; the version files record the linked project's service
 * versions.
 *
 * These MUST match the service versions the bundled CLI (SUPABASE_CLI_VERSION)
 * runs for the local stack — otherwise `supabase start`/`db push` reports a
 * spurious "different service versions … run `supabase link`" mismatch. A real
 * hosted project tracks the CLI's versions, so matching them is also the
 * faithful state. Update alongside SUPABASE_CLI_VERSION.
 */
const POOLER_URL_PATH = 'supabase/.temp/pooler-url';
// The CLI shim lives here: /usr/local/sbin is the first entry on the sandbox
// PATH (see SANDBOX_PATH), so it shadows the real `supabase` binary (installed
// in /usr/bin by the .deb) without renaming it.
const SUPABASE_SHIM_PATH = '/usr/local/sbin/supabase';
const REMOTE_VERSION_FILES: Record<string, string> = {
  'supabase/.temp/postgres-version': '17.6.1.064',
  'supabase/.temp/gotrue-version': 'v2.184.0',
  'supabase/.temp/rest-version': 'v14.1',
  'supabase/.temp/storage-version': 'v1.33.0',
};

/**
 * Run the per-session setup inside a sandbox created from the image:
 * docker socket access, leftover cleanup, optional service restriction, and
 * optional workspace seeding.
 */
export async function setupSupabaseSandbox(
  sandbox: DockerSandbox,
  options: SetupSupabaseSandboxOptions = {}
): Promise<string | undefined> {
  // The Supabase CLI is a local-stack component: install it here (not in the
  // base image) so tools-mode sandboxes don't have it. Everything below needs
  // the CLI, so it goes first — unless the scenario has the agent install it.
  const cliVersion = options.skipCliInstall
    ? undefined
    : await installSupabaseCli(
        sandbox,
        options.cliVersion,
        options.cliBuildPath
      );
  const lifecycle =
    options.lifecycle ??
    defaultLifecycle(
      sandbox,
      createLifecycleContext(sandbox, undefined, options.includeServices)
    );

  // Computed up front: the logging wrapper goes in before any harness call,
  // while the plain one keeps its old place after the start.
  const poolerUrlPath =
    options.hosted?.pgPort !== undefined
      ? `${sandbox.workdir}/${POOLER_URL_PATH}`
      : undefined;
  const callLog = options.skipCliInstall ? undefined : options.callLog;
  if (options.callLog && options.skipCliInstall) {
    console.warn(
      '[sandbox] no CLI call log: the scenario has the agent install the CLI'
    );
  }
  if (callLog) {
    sandbox.extraEnv = { ...sandbox.extraEnv, [HARNESS_CALL_ENV]: '1' };
    await installSupabaseCliWrapper(
      sandbox,
      options.includeServices,
      poolerUrlPath,
      options.hosted !== undefined,
      { armId: callLog.armId, nodeBin: await installCallLogger(sandbox) }
    );
  }

  // Let the non-root sandbox user talk to the mounted Docker socket by
  // joining the socket's group. chmod would also work but mutates the host
  // inode through the bind mount, leaving the host socket world-writable.
  await runOrThrow(
    sandbox,
    `SOCK_GID=$(stat -c '%g' /var/run/docker.sock) && ` +
      `GRP=$(getent group "$SOCK_GID" | cut -d: -f1) && ` +
      `[ -n "$GRP" ] || { groupadd -g "$SOCK_GID" docker-host && GRP=docker-host; } && ` +
      `usermod -aG "$GRP" node`,
    'grant docker socket access',
    { asRoot: true }
  );

  // Remove leftovers from previous eval runs that died before teardown.
  await cleanupEvalSupabaseResources(sandbox);

  if (options.hosted) {
    await linkSandboxToHostedPlatform(sandbox, options.hosted);
  }

  if (options.localDir) {
    await sandbox.copyToContainer(options.localDir, sandbox.workdir);
  }
  await lifecycle.prepare();

  // Remove a stack left by a run that died before teardown, so `supabase start`
  // doesn't boot from its database. This runs after the hosted link because
  // SUPABASE_PROJECT_ID names the stack.
  if (
    !options.skipCliInstall &&
    (await sandbox.fileExists('supabase/config.toml'))
  ) {
    await lifecycle.cleanup();
  }

  const projectRunning = options.projectRunning ?? true;
  if (projectRunning || options.seedSql !== undefined) {
    // Fail with a clear authoring error before `supabase start` does with a
    // confusing one: a prestarted project needs a config in the workspace.
    if (!(await sandbox.fileExists('supabase/config.toml'))) {
      throw new Error(
        'Starting the stack requires supabase/config.toml in the workspace'
      );
    }
    // Start the stack with the real binary first; the wrapper (installed next)
    // is for the agent's later commands, not this harness-side start.
    await lifecycle.start();
  }
  if (options.seedSql !== undefined) {
    await lifecycle.seed(options.seedSql);
    if (!projectRunning) await lifecycle.stop();
  }

  // Install the CLI shim regardless of projectRunning: it routes the agent's
  // linked DB commands at the hosted wire endpoint, and appends `-x` to any
  // `supabase start` the agent runs itself (so service exclusions hold even when
  // the stack is already up and the agent restarts it). No-op when there's
  // nothing to exclude and no hosted wire endpoint. Skipped when there's no CLI
  // installed yet to resolve and wrap (skipCliInstall).
  if (!options.skipCliInstall && !callLog) {
    await installSupabaseCliWrapper(
      sandbox,
      options.includeServices,
      poolerUrlPath,
      options.hosted !== undefined
    );
  }
  return cliVersion;
}

/**
 * The context a lifecycle factory gets. Its calls carry the harness marker,
 * so the logging wrapper records them as `caller: harness`.
 */
export function createLifecycleContext(
  sandbox: DockerSandbox,
  armId: string | undefined,
  includeServices: readonly string[] | undefined
): LifecycleContext {
  const harness = { [HARNESS_CALL_ENV]: '1' };
  return {
    armId,
    home: '/home/node',
    workspace: sandbox.workdir,
    includeServices,
    exec: (command, options) =>
      sandbox.runShell(command, { ...options, env: harness }),
    run: (argv, options = {}) => {
      const command = ['supabase', ...argv].map(quoteArg).join(' ');
      const piped =
        options.stdin === undefined
          ? command
          : `echo ${Buffer.from(options.stdin, 'utf8').toString('base64')} | base64 -d | ${command}`;
      return sandbox.runShell(piped, {
        timeoutMs: options.timeoutMs,
        env: harness,
      });
    },
  };
}

/** The harness's calls before lifecycle hooks existed, one hook each. */
export function defaultLifecycle(
  sandbox: DockerSandbox,
  ctx: LifecycleContext,
  status: () => Promise<CommandResult> = () =>
    sandbox.runShell('supabase status -o json')
): LocalStackLifecycle {
  return {
    prepare: async () => {},
    cleanup: async () => {
      await stopSupabaseProject(sandbox);
    },
    start: () => startSupabaseProject(sandbox, ctx.includeServices),
    seed: (sql) =>
      seedByStatement(sql, (statement) =>
        ctx.run(['db', 'query'], { stdin: statement })
      ),
    status,
    stop: async () => {
      const result = await ctx.run(['stop'], { timeoutMs: 120_000 });
      if (!result.ok) {
        throw new Error(
          `[supabase stop] failed: ${result.stderr || result.stdout}`
        );
      }
    },
    ensureReady: () => ensureEdgeRuntime(sandbox, ctx.includeServices, status),
    teardown: async () => {
      const failure = await stopSupabaseProject(sandbox);
      if (failure) throw new Error(failure);
    },
  };
}

/**
 * The default lifecycle with a factory's hooks laid over it. Default hooks
 * that read status (`ensureReady`) use the factory's `status` when it has one.
 */
export function resolveLifecycle(
  sandbox: DockerSandbox,
  ctx: LifecycleContext,
  factory?: LifecycleFactory
): LocalStackLifecycle {
  const custom = factory?.(ctx) ?? {};
  const status =
    custom.status ?? (() => sandbox.runShell('supabase status -o json'));
  return { ...defaultLifecycle(sandbox, ctx, status), ...custom };
}

function quoteArg(value: string): string {
  return /^[A-Za-z0-9_./:=@,+-]+$/.test(value)
    ? value
    : `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * Link the sandbox CLI to the mocked hosted platform (platform-lite) without
 * running `supabase link`: that command only writes the project ref to
 * supabase/.temp/project-ref and caches remote config, all of which we supply
 * directly. We write that same .temp/project-ref file so the linked ref
 * resolves exactly as it would after a real link, point the CLI at platform-lite
 * via a profile (api_url), and pass the token through $SUPABASE_ACCESS_TOKEN.
 * $SUPABASE_PROJECT_ID is kept as a redundant fallback for commands invoked
 * before a workspace project (config.toml) exists.
 *
 * platform-lite listens on the host (0.0.0.0); the sandbox reaches it at
 * host.docker.internal (mapped to the host gateway at container creation).
 */
async function linkSandboxToHostedPlatform(
  sandbox: DockerSandbox,
  hosted: { port: number; pgPort?: number; ref: string; accessToken: string }
): Promise<void> {
  const apiUrl = `http://host.docker.internal:${hosted.port}`;
  // Minimal valid profile: the CLI validates name/api_url/dashboard_url
  // (http_url) and project_host (hostname). Only api_url is functionally used
  // for `functions deploy` / `secrets set`.
  const profile = [
    'name: evals',
    `api_url: ${apiUrl}`,
    `dashboard_url: ${apiUrl}`,
    'project_host: supabase.co',
    '',
  ].join('\n');
  const files: Record<string, string> = {
    [EVAL_PROFILE_PATH]: profile,
    // Exactly what `supabase link` persists; the CLI reads (trimmed) the linked
    // ref from here when a command doesn't get an explicit --project-ref.
    [PROJECT_REF_PATH]: hosted.ref,
  };

  // When platform-lite exposed a Postgres-wire port, seed the `.temp` files a
  // real `supabase link` would: the pooler connection string the linked DB
  // commands dial, and the version files their compat probes read.
  //
  // Connection-string shape, the hard way learned from the CLI:
  //  - Plain `postgres` user + explicit port — NOT the Supavisor tenant form
  //    (`postgres.<ref>@…`), which makes the CLI rewrite the port to 5432.
  //  - `sslmode=disable` — the wire server answers SSL negotiation with "no", so
  //    pgx otherwise aborts with "server refused TLS connection".
  //  - Host = the IPv4 `host.docker.internal` resolves to. The bridge gateway
  //    does NOT reach host-bound ports, and the bare name can resolve to an
  //    unreachable IPv6; `getent ahostsv4` pins the reachable IPv4 (the same host
  //    the HTTP management API uses).
  // platform-lite's wire server ignores credentials and routes a single project
  // by fallback; SUPABASE_DB_PASSWORD is set so `db push` never prompts.
  if (hosted.pgPort !== undefined) {
    const resolved = (
      await sandbox.runShell(
        "getent ahostsv4 host.docker.internal | awk 'NR==1{print $1}'"
      )
    ).stdout.trim();
    const dbHost = resolved || 'host.docker.internal';
    files[POOLER_URL_PATH] =
      `postgresql://postgres:postgres@${dbHost}:${hosted.pgPort}/postgres?sslmode=disable`;
    Object.assign(files, REMOTE_VERSION_FILES);
  }

  await sandbox.writeFiles(files);
  sandbox.extraEnv = {
    ...sandbox.extraEnv,
    SUPABASE_ACCESS_TOKEN: hosted.accessToken,
    SUPABASE_PROFILE: `${sandbox.workdir}/${EVAL_PROFILE_PATH}`,
    SUPABASE_PROJECT_ID: hosted.ref,
    // The wire endpoint speaks plaintext (the SSL-negotiation shim answers "no
    // TLS"), and `db push`/`migration repair` otherwise default to a TLS-required
    // connection that hard-fails on the shim's refusal. `?sslmode=disable` in the
    // pooler-url is not honored on its own; PGSSLMODE is, so force it here.
    ...(hosted.pgPort !== undefined
      ? { SUPABASE_DB_PASSWORD: 'postgres', PGSSLMODE: 'disable' }
      : {}),
  };
}

/**
 * Start the local Supabase stack, excluding the services the session does not
 * need. Requires a workspace with supabase/config.toml.
 *
 * Retried on the shared registry backoff schedule: `supabase start` pulls the
 * stack's service images, so it fails on the same transient Docker Hub
 * 5xx/429s as the image build. A local-stack *timeout* is exempt (see
 * `isTerminal`): it points at a wedged service, not a registry blip, so
 * re-running it would just burn ~10 minutes per attempt (the CLI's own boot
 * timeout) for nothing.
 */
export async function startSupabaseProject(
  sandbox: DockerSandbox,
  includeServices?: readonly string[]
): Promise<void> {
  const command = buildSupabaseStartCommand(includeServices);
  await withTransientRetries(
    'supabase start',
    () => sandbox.runShell(command),
    {
      buildError: (result) =>
        new Error(`[supabase start] failed: ${result.stderr || result.stdout}`),
      // A boot timeout (coreutils `timeout` exits 124/137) means a service is
      // wedged, not that a pull blipped — don't retry it. Each retry would wait
      // out the full boot timeout again, so a persistently unhealthy stack could
      // waste the whole backoff schedule (~47 min) before surfacing the failure.
      isTerminal: (result) =>
        result.exitCode === 124 || result.exitCode === 137,
      // A failed start can leave a partial stack behind (some services pulled
      // and running, others not); reset it so retries start clean. Best-effort,
      // mirroring teardownSupabaseProject.
      beforeRetry: async () => {
        try {
          await sandbox.runShell('supabase stop --no-backup', {
            timeoutMs: 120_000,
          });
        } catch (err) {
          console.warn(
            '[sandbox] supabase stop between start retries failed (continuing):',
            err instanceof Error ? err.message : err
          );
        }
      },
    }
  );
}

/** `supabase start`, with the exclude flag when an include list is given. */
export function buildSupabaseStartCommand(
  includeServices: readonly string[] | undefined
): string {
  const excluded = computeExcludedServices(includeServices);
  return excluded.length > 0
    ? `supabase start -x ${excluded.join(',')}`
    : 'supabase start';
}

/**
 * Bring the edge runtime back if the agent's last command took it down.
 *
 * Since CLI 2.117.0 `supabase functions serve` removes the `edge_runtime`
 * container when it exits, leaving Kong with no upstream to resolve.
 * `supabase start` won't recreate it, it sees db and kong healthy and exits.
 */
export async function ensureEdgeRuntime(
  sandbox: DockerSandbox,
  includeServices?: readonly string[],
  readStatus: () => Promise<CommandResult> = () =>
    sandbox.runShell('supabase status -o json')
): Promise<void> {
  // Don't hand the scorer a service the eval deliberately left out.
  if (includeServices && !includeServices.includes('edge-runtime')) return;

  // `supabase status` is scoped to this workspace's project, unlike a
  // `docker ps` name filter which matches every project on the daemon. It
  // exits non-zero when the stack isn't running and drops FUNCTIONS_URL when
  // the edge runtime is gone.
  const status = await readStatus();
  if (status.exitCode !== 0) return;
  if (status.stdout.includes('"FUNCTIONS_URL"')) return;

  // No --no-verify-jwt, build-functions-007 expects a 401 without a key.
  await sandbox.runShell(
    'nohup supabase functions serve > /tmp/functions-serve.log 2>&1 & disown'
  );

  for (let attempt = 0; attempt < 10; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    const check = await readStatus();
    if (check.exitCode === 0 && check.stdout.includes('"FUNCTIONS_URL"'))
      return;
  }
  // Non-fatal, scorers that never invoke a function are unaffected.
  console.warn('[sandbox] edge runtime did not come back before scoring');
}

/**
 * Stop this workspace's local stack and remove any eval-created Supabase
 * containers/volumes/networks. Never throws, so teardown cannot mask an eval
 * failure or block sandbox cleanup; it returns what failed instead, for a
 * caller (a matrix run) that must not count such a run as clean.
 */
export async function teardownSupabaseProject(
  sandbox: DockerSandbox,
  lifecycle?: LocalStackLifecycle
): Promise<string[]> {
  const failures: string[] = [];
  if (lifecycle) {
    try {
      await lifecycle.teardown();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn('[sandbox] lifecycle teardown failed:', message);
      failures.push(`lifecycle teardown: ${message}`);
    }
  } else {
    const failure = await stopSupabaseProject(sandbox);
    if (failure) failures.push(failure);
  }
  await cleanupEvalSupabaseResources(sandbox);
  return failures;
}

/**
 * Stop this workspace's stack and delete its volumes, leaving other local
 * stacks alone. Logs a failure instead of throwing, and returns it.
 */
async function stopSupabaseProject(
  sandbox: DockerSandbox
): Promise<string | undefined> {
  try {
    const stop = await sandbox.runShell('supabase stop --no-backup', {
      timeoutMs: 120_000,
    });
    if (!stop.ok) {
      const detail = (stop.stderr || stop.stdout).trim();
      console.warn(
        `[sandbox] supabase stop --no-backup exited ${stop.exitCode}: ${detail}`
      );
      return `supabase stop --no-backup exited ${stop.exitCode}: ${detail}`;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn('[sandbox] supabase stop --no-backup failed:', message);
    return `supabase stop --no-backup: ${message}`;
  }
  return undefined;
}

/**
 * Remove Supabase containers/volumes/networks belonging to eval workspaces,
 * plus sandbox containers leaked by crashed runs. Eval project ids start with
 * `sandbox-` (the `supabase init` default is the workspace directory
 * basename, and seeded workspaces follow the same convention), so matching is
 * anchored on that prefix — a substring filter would catch developers' own
 * resources that merely contain "sandbox-".
 */
async function cleanupEvalSupabaseResources(
  sandbox: DockerSandbox
): Promise<void> {
  // Stack resources, identified by the Supabase CLI's own project label.
  const projectLabel = 'com.supabase.cli.project';
  const selfId = sandbox.id.slice(0, 12);
  const commands = [
    `docker ps -a --filter label=${projectLabel} --format '{{.ID}} {{.Label "${projectLabel}"}}' | awk '$2 ~ /^sandbox-/ {print $1}' | xargs -r docker rm -f`,
    `docker volume ls -q | grep -E '^supabase_[a-z_]+_sandbox-' | xargs -r docker volume rm -f`,
    `docker network ls --format '{{.Name}}' | grep -E '^supabase_network_sandbox-' | xargs -r docker network rm`,
    // Sandbox containers from runs that died before stop() (never this one).
    `docker ps -aq --filter label=${SANDBOX_CONTAINER_LABEL} | grep -v '^${selfId}' | xargs -r docker rm -f`,
  ];
  for (const command of commands) {
    try {
      await sandbox.runShellAsRoot(`{ ${command}; } 2>/dev/null || true`);
    } catch (err) {
      console.warn(
        '[sandbox] docker cleanup error (best-effort):',
        err instanceof Error ? err.message : err
      );
    }
  }
}

/**
 * The CLI only has an exclude flag (`supabase start -x`), so invert a list of
 * required services into the services to exclude. Validates service names.
 */
export function computeExcludedServices(
  includeServices: readonly string[] | undefined
): SupabaseService[] {
  // Omitted → full stack (exclude nothing). An explicit empty list is distinct:
  // it means "only the always-on database", so it falls through and excludes
  // every optional service below.
  if (includeServices === undefined) return [];

  const invalid = includeServices.filter(
    (service) => !ALL_SUPABASE_SERVICES.includes(service as SupabaseService)
  );
  if (invalid.length > 0) {
    throw new Error(
      `invalid Supabase services: ${invalid.join(', ')} (valid: ${ALL_SUPABASE_SERVICES.join(', ')})`
    );
  }
  const included = new Set(includeServices);
  return ALL_SUPABASE_SERVICES.filter((service) => !included.has(service));
}

/**
 * A thin shim that shadows the `supabase` binary on PATH to transparently
 * adjust two classes of commands the agent types — there is no other seam:
 *
 *  - `supabase start` gets the service `-x` exclude flag appended (a slice flag,
 *    so an agent-passed list merges with ours).
 *  - `supabase link` gets `--dns-resolver native` appended (unless the agent
 *    already picked a resolver). The mocked platform lives at
 *    host.docker.internal, a Docker-injected `/etc/hosts` entry only the native
 *    OS resolver sees; the CLI's default resolver queries public DNS, gets
 *    NXDOMAIN, and the link fails. The harness pre-links the project, so a real
 *    `link` is never required — but an agent that re-runs it (e.g. while
 *    diagnosing) would otherwise dead-end on infra rather than the task. This
 *    is the same "make the agent's own command reach platform-lite" redirect as
 *    the `--db-url` one below.
 *  - Linked DB workflows (`db push`/`db pull`/`db dump`/`migration repair`/
 *    `migration list`) get `--db-url <pooler-url>` appended, pointing at the
 *    mocked hosted project's Postgres-wire endpoint. This is required because
 *    the CLI hardcodes the *linked* database port to 5432 (internal/utils/
 *    flags/db_url.go and internal/utils/connect.go), so a linked `db push` can
 *    never reach platform-lite's ephemeral wire port — only an explicit
 *    `--db-url` uses the connection string verbatim. The agent still types a
 *    plain `supabase db push`; the redirect is invisible, like the API mock.
 *
 * It `exec`s the real binary by its absolute path (`realBin`), so it shadows by
 * PATH precedence without renaming the real binary, and never recurses.
 */
export function buildServiceWrapperScript(
  realBin: string,
  excluded: readonly SupabaseService[],
  poolerUrlPath?: string,
  hosted?: boolean
): string {
  const lines = ['#!/bin/bash', `REAL=${JSON.stringify(realBin)}`];
  if (excluded.length > 0) {
    lines.push(
      `if [ "$1" = "start" ]; then shift; exec "$REAL" start "$@" -x ${excluded.join(',')}; fi`
    );
  }
  if (hosted) {
    lines.push(
      `if [ "$1" = "link" ] && [[ " $* " != *" --dns-resolver "* ]]; then shift; exec "$REAL" link "$@" --dns-resolver native; fi`
    );
  }
  if (poolerUrlPath) {
    lines.push(
      `POOLER_URL_FILE=${JSON.stringify(poolerUrlPath)}`,
      `case "$1 $2" in`,
      `  "db push"|"db pull"|"db dump"|"migration repair"|"migration list")`,
      `    if [ -f "$POOLER_URL_FILE" ] && [[ " $* " != *" --db-url "* ]] && [[ " $* " != *" --local "* ]]; then`,
      `      exec "$REAL" "$@" --db-url "$(cat "$POOLER_URL_FILE")"`,
      `    fi ;;`,
      `esac`
    );
  }
  lines.push(`exec "$REAL" "$@"`);
  return lines.join('\n');
}

/**
 * Install the CLI shim at {@link SUPABASE_SHIM_PATH} — the first entry on the
 * sandbox PATH — so it shadows the real `supabase` binary for the agent's
 * commands. Unlike a rename, this leaves a single real binary in place; the shim
 * `exec`s it by absolute path. Written as file data (no heredoc) via
 * {@link DockerSandbox.writeRootFile}. No-op when there's nothing to rewrite.
 */
async function installSupabaseCliWrapper(
  sandbox: DockerSandbox,
  includeServices: readonly string[] | undefined,
  poolerUrlPath?: string,
  hosted?: boolean,
  callLog?: { armId: string; nodeBin: string }
): Promise<void> {
  const excluded = computeExcludedServices(includeServices);
  // Nothing to do: no services to exclude, no hosted wire to route at, no
  // hosted platform to fix `link`'s DNS resolver for, and no calls to log.
  if (excluded.length === 0 && !poolerUrlPath && !hosted && !callLog) return;

  // Resolve the real binary before the shim shadows it (so this can't resolve to
  // the shim); the shim then execs this absolute path and never recurses.
  const real = (
    await sandbox.runShellAsRoot('command -v supabase')
  ).stdout.trim();
  if (!real || real === SUPABASE_SHIM_PATH) {
    throw new Error(
      `could not resolve the real supabase binary before installing the CLI shim (got ${JSON.stringify(real)})`
    );
  }

  const script = buildServiceWrapperScript(
    real,
    excluded,
    poolerUrlPath,
    hosted
  );
  await sandbox.writeRootFile(
    SUPABASE_SHIM_PATH,
    callLog ? withCallLogging(script, callLog) : script,
    '0755'
  );
  await assertAgentResolves(sandbox, 'supabase', SUPABASE_SHIM_PATH);
}

async function runOrThrow(
  sandbox: DockerSandbox,
  command: string,
  label: string,
  options: { asRoot?: boolean } = {}
): Promise<void> {
  const result = options.asRoot
    ? await sandbox.runShellAsRoot(command)
    : await sandbox.runShell(command);
  if (!result.ok) {
    throw new Error(`[${label}] failed: ${result.stderr || result.stdout}`);
  }
}
