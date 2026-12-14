#!/usr/bin/env tsx

import {
  APIError,
  Sandbox,
  type NetworkPolicy,
  type NetworkPolicyRule,
} from '@vercel/sandbox';
import type { EvalMetadata, ExperimentConfig } from '@supabase-evals/core';
import { parseEvalMarkdown } from '@supabase-evals/core/eval-markdown';
import {
  rawEvalResultSchema,
  sandboxUsageSchema,
  type SandboxUsage,
} from '@supabase-evals/core/eval-metadata';
import { resolveCliVersion, type CliChannel } from '@supabase-evals/sandbox';
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pLimit from 'p-limit';
import pRetry, { AbortError } from 'p-retry';
import { z } from 'zod';
import { positiveInteger, readFlag } from '../lib/cli-args.js';
import { SPARK_PROXY_BYPASS } from '../../../experiments/spark/lib/runtime.js';
import { discoverExperimentFiles } from '../lib/experiment-files.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
/** Base for sandbox URLs printed during runs */
const SANDBOX_DASHBOARD_URL = 'https://vercel.com/supabase/evals/sandboxes';
/**
 * Provider keys the sandbox firewall injects into outbound requests, so the
 * agent only sees a placeholder. A CLI calling a domain missing here sends the
 * placeholder and gets a 401.
 * @see https://vercel.com/docs/sandbox/concepts/firewall#credentials-brokering
 */
export const BROKERED_KEYS: {
  name: string;
  domain: string;
  headers: (key: string) => Record<string, string>;
  /** Stand-in written to the sandbox `.env`; defaults to `BROKERED_KEY_PLACEHOLDER`. */
  placeholder?: string;
}[] = [
  {
    name: 'ANTHROPIC_API_KEY',
    domain: 'api.anthropic.com',
    headers: (key) => ({ 'x-api-key': key }),
  },
  {
    name: 'OPENAI_API_KEY',
    domain: 'api.openai.com',
    headers: (key) => ({ authorization: `Bearer ${key}` }),
  },
  {
    name: 'XAI_API_KEY',
    domain: 'api.x.ai',
    headers: (key) => ({ authorization: `Bearer ${key}` }),
  },
  {
    name: 'AI_GATEWAY_API_KEY',
    domain: 'ai-gateway.vercel.sh',
    headers: (key) => ({ authorization: `Bearer ${key}` }),
  },
  {
    name: 'SUPABASE_EVALS_STAGING_ACCESS_TOKEN',
    domain: 'api.supabase.green',
    headers: (key) => ({ authorization: `Bearer ${key}` }),
    // The Supabase CLI rejects tokens that don't match ^sbp_[a-f0-9]{40}$.
    placeholder: `sbp_${'0'.repeat(40)}`,
  },
];
export const BROKERED_KEY_PLACEHOLDER = 'injected-by-sandbox-firewall';
/** Non-secret values forwarded into the sandbox; keys belong in `BROKERED_KEYS`. */
export const FORWARDED_ENV_NAMES = [
  'SUPABASE_CLI_STABLE_VERSION',
  'SUPABASE_CLI_BETA_VERSION',
  'SUPABASE_CLI_NEXT_VERSION',
  'SUPABASE_EVALS_STAGING_ORG_ID',
  'SUPABASE_EVALS_STAGING_REGION',
  'GITHUB_RUN_ID',
];
const CLI_CHANNEL_ENV: Record<CliChannel, string> = {
  stable: 'SUPABASE_CLI_STABLE_VERSION',
  beta: 'SUPABASE_CLI_BETA_VERSION',
  next: 'SUPABASE_CLI_NEXT_VERSION',
};
/**
 * Slack for the non-agent work inside `pnpm eval` (supabase start, resets,
 * scoring, export). Cold image pulls alone can take ~10 min.
 */
const EVAL_TIMEOUT_BUFFER_MS = 25 * 60 * 1_000;
/**
 * Covers the sandbox steps outside the eval command timer (setup before it,
 * pack/download after) so there's buffer time after eval timeout to read logs
 * before the platform kills the sandbox.
 */
const SANDBOX_TIMEOUT_BUFFER_MS = 10 * 60 * 1_000;

const evalPairSchema = z.object({
  eval_id: z.string(),
  experiment: z.string(),
  eval_suite: z.string(),
});
export type EvalPair = z.infer<typeof evalPairSchema>;

interface RunnerOptions {
  pairs: EvalPair[];
  revision: string;
  repoUrl: string;
  outputDir: string;
  runs: number;
  timeoutSec: number;
  concurrency: number;
  vcpus: number;
}

// A pair's runs are independent samples, so each gets its own Sandbox job.
export type EvalJob = { pair: EvalPair; run: number };

export function expandJobs(
  pairs: readonly EvalPair[],
  runs: number
): EvalJob[] {
  return pairs.flatMap((pair) =>
    Array.from({ length: runs }, (_, index) => ({ pair, run: index + 1 }))
  );
}

interface PairOptions extends RunnerOptions {
  pair: EvalPair;
  run: number;
  attempt: number;
  pins: Record<string, string>;
}

/**
 * Resolves each requested CLI channel's pin once, so every sandbox job in a
 * fan-out runs against the same concrete version rather than each resolving
 * independently and risking a mid-run release landing between them. An
 * already-set env var is used verbatim, matching the workflow/manual
 * override path in resolveCliVersion. An empty set does no network work.
 */
export async function resolveChannelPins(
  channels: ReadonlySet<CliChannel>
): Promise<Record<string, string>> {
  const resolved = await Promise.all(
    [...channels].map(async (channel) => {
      const envVar = CLI_CHANNEL_ENV[channel];
      // A workflow that exports a blank input still sets the env var, so
      // blank/whitespace must be treated as unset rather than as a pin of ''.
      const override = process.env[envVar]?.trim();
      return [envVar, override || (await resolveCliVersion(channel))] as const;
    })
  );
  return Object.fromEntries(resolved);
}

export interface RequiredCliChannelsDeps {
  loadEvalMetadata: (pair: EvalPair) => Pick<EvalMetadata, 'cliVersion'>;
  loadExperimentConfig: (
    experiment: string
  ) => Promise<{ localStack?: { cliChannel?: CliChannel } }>;
}

/**
 * Maps a pair set to the CLI channels at least one pair needs, so
 * resolveChannelPins only resolves those. An eval's own `cliVersion`
 * frontmatter is an exact pin that wins over its experiment's channel and
 * needs no resolution; a pair whose experiment has no `localStack.cliChannel`
 * needs none either.
 */
export async function requiredCliChannels(
  pairs: readonly EvalPair[],
  { loadEvalMetadata, loadExperimentConfig }: RequiredCliChannelsDeps
): Promise<Set<CliChannel>> {
  const channels = new Set<CliChannel>();
  const configs = new Map<string, ReturnType<typeof loadExperimentConfig>>();

  for (const pair of pairs) {
    if (loadEvalMetadata(pair).cliVersion !== undefined) continue;

    const ref = `${pair.eval_suite}/${pair.experiment}`;
    let config = configs.get(ref);
    if (!config) {
      config = loadExperimentConfig(ref);
      configs.set(ref, config);
    }
    const channel = (await config).localStack?.cliChannel;
    if (channel) channels.add(channel);
  }

  return channels;
}

/** Mirrors run-eval.ts's evals/<suite>/<id>/PROMPT.md convention. */
function loadEvalMetadata(pair: EvalPair): EvalMetadata {
  const promptPath = join(
    ROOT,
    'evals',
    pair.eval_suite,
    pair.eval_id,
    'PROMPT.md'
  );
  return parseEvalMarkdown(readFileSync(promptPath, 'utf8'), promptPath)
    .metadata;
}

const EXPERIMENTS_DIR = join(ROOT, 'experiments');

let experimentPaths: Promise<Map<string, string>> | undefined;

function experimentPathsByName(): Promise<Map<string, string>> {
  experimentPaths ??= discoverExperimentFiles(EXPERIMENTS_DIR).then(
    (files) =>
      new Map(files.map((file) => [`${file.suite}/${file.name}`, file.path]))
  );
  return experimentPaths;
}

/**
 * Throws rather than treating a config it can't find as needing no channel,
 * which would silently resolve every channel per-sandbox again.
 */
async function loadExperimentConfig(
  experiment: string
): Promise<ExperimentConfig> {
  const path = (await experimentPathsByName()).get(experiment);
  if (!path) {
    throw new Error(
      `no experiment config found for "${experiment}" under ${relative(ROOT, EXPERIMENTS_DIR)}`
    );
  }
  const mod = await import(pathToFileURL(path).href);
  return mod.default as ExperimentConfig;
}

interface SandboxCommandOptions {
  cmd: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  sudo?: boolean;
  timeoutMs?: number;
}

class SandboxCommandError extends Error {
  constructor(
    readonly step: string,
    exitCode: number,
    output: string
  ) {
    const detail = output.trim().slice(-4_000);
    super(`${step} exited with code ${exitCode}${detail ? `\n${detail}` : ''}`);
    this.name = 'SandboxCommandError';
  }
}

/** Runs every item while keeping at most `concurrency` promises active. */
export async function runBounded<T, R>(
  items: readonly T[],
  concurrency: number,
  run: (item: T) => Promise<R>
): Promise<PromiseSettledResult<R>[]> {
  const limit = pLimit(concurrency);
  return Promise.allSettled(items.map((item) => limit(run, item)));
}

/** Runs all pairs and reports failures only after independent work finishes. */
async function runPairs(options: RunnerOptions): Promise<void> {
  const credentials = vercelCredentialsFromEnv();
  const jobs = expandJobs(options.pairs, options.runs);
  console.log(
    `${options.pairs.length} pair(s) x ${options.runs} run(s) = ${jobs.length} sandbox job(s), ` +
      `max ${options.concurrency} at a time`
  );

  // Resolved once, for only the channels this run's pairs actually need, so
  // every job below writes the same pin rather than each sandbox resolving
  // its own channel version independently.
  const channels = await requiredCliChannels(options.pairs, {
    loadEvalMetadata,
    loadExperimentConfig,
  });
  const pins = await resolveChannelPins(channels);

  const results = await runBounded(
    jobs,
    options.concurrency,
    async ({ pair, run }) => {
      try {
        await pRetry(
          (attempt) =>
            runPairOnce(
              {
                ...options,
                pair,
                run,
                attempt,
                pins,
              },
              credentials
            ),
          {
            retries: 2,
            factor: 2,
            minTimeout: 5_000,
            maxTimeout: 30_000,
            randomize: true,
            onFailedAttempt: ({
              error,
              attemptNumber,
              retriesLeft,
              retryDelay,
            }) => {
              const retrying = retriesLeft > 0;
              console.warn(
                `${jobLabel(pair, run)} attempt ${attemptNumber} failed${retrying ? `, retrying in ${Math.round(retryDelay / 1000)}s` : ', not retrying'}: ${firstLine(errorMessage(error))}`
              );
            },
          }
        );
        console.log(`SANDBOX OK ${jobLabel(pair, run)}`);
      } catch (error) {
        console.error(
          `SANDBOX FAILED ${jobLabel(pair, run)}: ${errorMessage(error)}`
        );
        throw error;
      }
    }
  );

  reportVcpuQuota(sandboxVcpuStats.snapshot());

  const failures: string[] = [];
  for (let index = 0; index < results.length; index += 1) {
    const job = jobs[index];
    const result = results[index];
    if (!job || !result || result.status === 'fulfilled') continue;
    failures.push(
      `${jobLabel(job.pair, job.run)}: ${errorMessage(result.reason)}`
    );
  }

  if (failures.length > 0) {
    throw new AggregateError(
      failures.map((message) => new Error(message)),
      `${failures.length} Sandbox eval run(s) failed`
    );
  }
}

export function sparkWarpMdm(clientId: string, clientSecret: string): string {
  const entries = Object.entries({
    organization: 'supabase',
    auth_client_id: clientId,
    auth_client_secret: clientSecret,
    service_mode: 'proxy',
    warp_tunnel_protocol: 'masque',
  }).map(
    ([key, value]) =>
      `<key>${key}</key><string>${value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</string>`
  );
  return `<dict>${entries.join('')}<key>proxy_port</key><integer>40000</integer></dict>`;
}

export async function runPairOnce(
  options: PairOptions,
  credentials: VercelCredentials
): Promise<void> {
  const { pair, run } = options;
  const label = jobLabel(pair, run);
  let sandbox: Sandbox | undefined;
  let pendingResult: PendingResult | undefined;
  let sparkSetupInstalled = false;
  const spark = pair.eval_suite === 'spark';
  const sparkConfig = spark
    ? Object.fromEntries(
        [
          'CLOUDFLARE_WARP_CLIENT_ID',
          'CLOUDFLARE_WARP_CLIENT_SECRET',
          'SPARK_API_URL',
        ].map((name) => {
          const value = process.env[name];
          if (!value) throw new AbortError(`Missing ${name}`);
          return [name, value];
        })
      )
    : {};

  try {
    sandbox = await createTrackedSandbox(() =>
      createSandbox(label, options.vcpus, {
        ...credentials,
        name: sandboxName(pair, run),
        ...(spark
          ? { image: 'vercel/sandbox/universal' }
          : { runtime: 'node24' }),
        source: {
          type: 'git',
          url: options.repoUrl,
          revision: options.revision,
          depth: 1,
        },
        resources: { vcpus: options.vcpus },
        timeout:
          options.timeoutSec * 1_000 +
          EVAL_TIMEOUT_BUFFER_MS +
          SANDBOX_TIMEOUT_BUFFER_MS,
        persistent: false,
        networkPolicy: brokeredNetworkPolicy(),
        // Sandboxes cap out at five tags.
        tags: {
          workflow_run: process.env.GITHUB_RUN_ID ?? 'local',
          experiment: tagValue(pair.experiment),
          eval: tagValue(pair.eval_id),
          run_index: String(run),
        },
      })
    );
    console.log(
      `${label} attempt ${options.attempt}: ${SANDBOX_DASHBOARD_URL}/${sandbox.name}`
    );

    const repoCwd = spark ? `${sandbox.cwd}/evals` : sandbox.cwd;
    await runSandboxCommand(sandbox, label, 'initialize submodules', {
      cmd: 'git',
      args: [
        '-c',
        'url.https://github.com/.insteadOf=git@github.com:',
        'submodule',
        'update',
        '--init',
        '--recursive',
      ],
      cwd: repoCwd,
      timeoutMs: 2 * 60 * 1_000,
    });
    if (spark) {
      await sandbox.writeFiles([
        {
          path: '/tmp/redact-spark-result.ts',
          content: readFileSync(
            new URL('./redact-spark-result.ts', import.meta.url)
          ),
        },
        {
          path: '/tmp/spark-warp-secrets.json',
          content: Buffer.from(
            JSON.stringify([
              ...Object.values(sparkConfig),
              new URL(sparkConfig.SPARK_API_URL).hostname,
            ])
          ),
          mode: 0o600,
        },
        {
          path: '/tmp/spark-warp-mdm.xml',
          content: Buffer.from(
            sparkWarpMdm(
              sparkConfig.CLOUDFLARE_WARP_CLIENT_ID,
              sparkConfig.CLOUDFLARE_WARP_CLIENT_SECRET
            )
          ),
          mode: 0o600,
        },
      ]);
      await runSandboxCommand(sandbox, label, 'install Spark WARP proxy', {
        cmd: 'bash',
        args: [
          '-euo',
          'pipefail',
          '-c',
          readFileSync(
            new URL('./setup-spark-warp.sh', import.meta.url),
            'utf8'
          ),
        ],
        sudo: true,
        timeoutMs: 10 * 60 * 1_000,
      });
      sparkSetupInstalled = true;
      for (const cmd of ['warp-svc', 'dockerd']) {
        await sandbox.runCommand({ cmd, sudo: true, detached: true });
      }
      await runSandboxCommand(sandbox, label, 'connect Spark WARP proxy', {
        cmd: 'bash',
        args: [
          '-euo',
          'pipefail',
          '-c',
          `umask 077
exec >>/tmp/spark-setup.log 2>&1
for attempt in {1..60}; do
  warp-cli --accept-tos registration show >/dev/null 2>&1 && break
  sleep 1
done
warp-cli --accept-tos connect
for attempt in {1..60}; do
  if warp-cli --accept-tos status | grep -F 'Status update: Connected' >/dev/null && docker info >/dev/null 2>&1; then
    chmod 666 /var/run/docker.sock
    exit 0
  fi
  sleep 1
done
echo 'WARP did not connect' >&2
exit 1`,
        ],
        sudo: true,
        timeoutMs: 3 * 60 * 1_000,
      });
    } else {
      await runSandboxCommand(sandbox, label, 'install Docker', {
        cmd: 'dnf',
        args: ['install', '-y', '-q', 'docker'],
        sudo: true,
        timeoutMs: 3 * 60 * 1_000,
      });
      await sandbox.runCommand({
        cmd: 'dockerd',
        sudo: true,
        detached: true,
      });
      await runSandboxCommand(sandbox, label, 'start Docker', {
        cmd: 'bash',
        args: [
          '-c',
          'for i in $(seq 60); do docker info >/dev/null 2>&1 && chmod 666 /var/run/docker.sock && exit 0; sleep 1; done; echo "dockerd not ready" >&2; exit 1',
        ],
        sudo: true,
        timeoutMs: 90_000,
      });
    }
    // Installs the pnpm version pinned by packageManager in the checked-out
    // root package.json so the two can't drift.
    await runSandboxCommand(sandbox, label, 'install pnpm', {
      cmd: 'bash',
      args: [
        '-c',
        `npm install --global "$(node -p 'require("./package.json").packageManager')"`,
      ],
      cwd: repoCwd,
      sudo: true,
      timeoutMs: 2 * 60 * 1_000,
    });
    await runSandboxCommand(sandbox, label, 'install dependencies', {
      cmd: 'pnpm',
      args: ['install', '--frozen-lockfile'],
      cwd: repoCwd,
      timeoutMs: 6 * 60 * 1_000,
    });

    await sandbox.writeFiles([
      {
        path: `${repoCwd}/.env`,
        content: `${agentEnvironment(options.pins)}\n${
          spark
            ? [
                `SPARK_API_URL=${sparkConfig.SPARK_API_URL}`,
                'SPARK_PROXY_URL=http://127.0.0.1:40000',
                'SPARK_REDACTION_PATH=/tmp/spark-redactions.json',
              ].join('\n')
            : ''
        }\n`,
        mode: 0o600,
      },
    ]);
    console.log(`${label} run eval`);
    await runSandboxCommand(
      sandbox,
      label,
      'run eval',
      {
        cmd: 'pnpm',
        args: [
          'eval',
          '--',
          '--experiment',
          pair.experiment,
          '--eval',
          pair.eval_id,
          '--run-index',
          String(run),
          '--timeout-sec',
          String(options.timeoutSec),
        ],
        cwd: repoCwd,
        // Node reads this startup flag before --env-file is loaded.
        env: spark
          ? {
              HTTPS_PROXY: 'http://127.0.0.1:40000',
              NODE_USE_ENV_PROXY: '1',
              NO_PROXY: SPARK_PROXY_BYPASS,
              DOCKER_BUILDKIT: '0',
            }
          : undefined,
        timeoutMs: options.timeoutSec * 1_000 + EVAL_TIMEOUT_BUFFER_MS,
      },
      !spark
    );
    await runSandboxCommand(sandbox, label, 'validate result', {
      cmd: 'test',
      args: [
        '-f',
        `results/${pair.eval_suite}/${pair.experiment}/${pair.eval_id}/run-${run}/result.json`,
      ],
      cwd: repoCwd,
      timeoutMs: 30_000,
    });
    if (spark) {
      await runSandboxCommand(sandbox, label, 'sanitize Spark result', {
        cmd: 'node',
        args: [
          '/tmp/redact-spark-result.ts',
          `${repoCwd}/results/${pair.eval_suite}/${pair.experiment}/${pair.eval_id}/run-${run}/result.json`,
        ],
        sudo: true,
        timeoutMs: 30_000,
      });
    } else {
      await runSandboxCommand(sandbox, label, 'pack workspace', {
        cmd: 'sh',
        args: [
          '-c',
          packWorkspaceScript(
            `results/${pair.eval_suite}/${pair.experiment}/${pair.eval_id}/run-${run}/workspace`,
            '/tmp/eval-workspace.tgz'
          ),
        ],
        cwd: repoCwd,
        timeoutMs: 3 * 60 * 1_000,
      });
    }
    pendingResult = await downloadResults(
      sandbox,
      pair,
      run,
      options.outputDir,
      spark ? repoCwd : ''
    );
  } catch (error) {
    if (spark) {
      const step =
        error instanceof SandboxCommandError ? error.step : 'setup or download';
      const safeError = new Error(
        `Spark ${step} failed. Inspect private Sandbox logs.`
      );
      throw error instanceof AbortError ? new AbortError(safeError) : safeError;
    }
    if (error instanceof Error) throw error;
    throw new Error(String(error));
  } finally {
    if (sandbox) {
      if (sparkSetupInstalled) {
        try {
          await runSandboxCommand(sandbox, label, 'deregister WARP', {
            cmd: 'bash',
            args: [
              '-euo',
              'pipefail',
              '-c',
              `umask 077
exec >>/tmp/spark-setup.log 2>&1
rm -f /var/lib/cloudflare-warp/mdm.xml
warp-cli --accept-tos disconnect
warp-cli --accept-tos registration delete
if warp-cli --accept-tos registration show >/dev/null 2>&1; then
  echo 'WARP registration still present' >&2
  exit 1
fi`,
            ],
            sudo: true,
            timeoutMs: 30_000,
          });
          console.log(`${label} WARP registration deleted`);
        } catch {
          console.warn(
            `${label} WARP deregistration failed. Continuing VM cleanup.`
          );
        }
      }
      const sandboxUsage = await cleanupSandbox(sandbox, label);
      liveSandboxes.delete(sandbox);
      if (pendingResult) finalizeResult(pendingResult, sandboxUsage);
    }
  }
}

/**
 * Vercel Sandbox's team-wide vCPU allocation quota. It's a token bucket holding
 * one minute of the current rate, and the rate climbs while the team consumes at full rate.
 * https://vercel.com/docs/limits#dynamic-quotas
 */
export const SANDBOX_VCPU_QUOTA = {
  startPerMinute: 150,
  rampPerMinute: 500,
  maxPerMinute: 5_000,
  /** The rate holds this long after the last full-rate use, then decays. */
  holdMs: 10 * 60_000,
};

/** Share of the allowance left unspent for other projects on the team. */
const VCPU_RESERVE_FRACTION = 0.2;

/** How long a cold start waits on its first create's reply before assuming the defaults. */
const VCPU_PROBE_TIMEOUT_MS = 30_000;

/**
 * Mirrors the quota client-side so sandbox creates wait their turn instead of
 * bursting into 429s, resyncing from the API's quota headers. Grants are FIFO.
 */
export class VcpuPacer {
  readonly #queue = pLimit(1);
  #waiting = false;
  #rate = SANDBOX_VCPU_QUOTA.startPerMinute;
  #tokens = SANDBOX_VCPU_QUOTA.startPerMinute;
  #updatedAt = Date.now();
  #saturatedAt = Number.NEGATIVE_INFINITY;
  /** True on a cold start, until one create's reply has reported the real quota. */
  #unprobed = true;
  /** The cold start's first create, which the rest of the queue waits on. */
  #probe: { answered: Promise<void>; resolve: () => void } | undefined;

  /**
   * Resolves once `vcpus` fit in the allowance, leaving the reserve unspent.
   * On a cold start the first create goes out alone and the rest wait for its
   * reply, so the allowance starts from what the API reports, not a guess.
   */
  acquire(vcpus: number): Promise<void> {
    return this.#queue(async () => {
      this.#refill(false);
      if (this.#unprobed) {
        if (!this.#probe) {
          let resolve = () => {};
          const answered = new Promise<void>((done) => {
            resolve = done;
          });
          this.#probe = { answered, resolve };
          this.#tokens -= vcpus;
          return;
        }
        // A reply that never comes falls back to the documented defaults.
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          this.#probe.answered,
          new Promise<void>((done) => {
            timer = setTimeout(done, VCPU_PROBE_TIMEOUT_MS);
          }),
        ]);
        clearTimeout(timer);
        this.#settleProbe();
        this.#refill(false);
      }
      // Only shrinks, so a ramp can't keep moving the target but a 429 can lower it.
      let reserve = VCPU_RESERVE_FRACTION * this.#rate;
      for (;;) {
        reserve = Math.min(reserve, VCPU_RESERVE_FRACTION * this.#rate);
        // Like the API, a full bucket admits a request bigger than the allowance.
        const needed = Math.min(vcpus + reserve, this.#rate);
        if (this.#tokens >= needed) {
          this.#tokens -= vcpus;
          return;
        }
        this.#waiting = true;
        await sleep(Math.ceil(((needed - this.#tokens) / this.#rate) * 60_000));
        this.#waiting = false;
        this.#refill(true);
      }
    });
  }

  /**
   * Resyncs from a create response's quota headers:
   * https://vercel.com/docs/limits#rate-limit-headers
   * A limit outside the vCPU quota's range belongs to another quota. Remaining
   * only lowers the allowance, since it doesn't count creates still in flight.
   * The exception is a cold start's first reply: nothing else is in flight
   * then, so its remaining becomes the allowance, whatever the starting rate.
   */
  sync(status: number, limit?: number, remaining?: number): void {
    this.#refill(false);
    const probing = this.#unprobed;
    if (
      limit !== undefined &&
      limit >= 1 &&
      limit <= SANDBOX_VCPU_QUOTA.maxPerMinute
    ) {
      // Trusted until the hold expires, like a rate we ramped to ourselves.
      this.#rate = limit;
      this.#saturatedAt = this.#updatedAt;
      if (remaining !== undefined)
        this.#tokens = probing ? remaining : Math.min(this.#tokens, remaining);
    }
    if (status === 429) {
      // Spent even when the headers are missing or belong to another quota.
      this.#tokens = Math.min(this.#tokens, 0);
      this.#saturatedAt = this.#updatedAt;
    }
    this.#tokens = Math.min(this.#tokens, this.#rate);
    this.#settleProbe();
  }

  /** For a create that failed without a response, so a cold start isn't left waiting on it. */
  abandon(): void {
    this.#settleProbe();
  }

  /** Ends the cold start and lets the queued creates through. */
  #settleProbe(): void {
    if (!this.#unprobed) return;
    this.#unprobed = false;
    // Holds off the next cold start even when the reply carried no quota headers.
    this.#saturatedAt = Date.now();
    this.#probe?.resolve();
    this.#probe = undefined;
  }

  /** `saturated` means callers waited the whole interval, so the rate ramps. */
  #refill(saturated: boolean): void {
    const now = Date.now();
    // Clamped so a wall-clock step back can't shrink the bucket or the rate.
    const minutes = Math.max(0, now - this.#updatedAt) / 60_000;
    this.#updatedAt = now;
    this.#tokens += this.#rate * minutes;
    // A caller sleeping on the bucket means a `sync` mid-wait is saturated too.
    if (saturated || this.#waiting) {
      this.#rate = Math.min(
        SANDBOX_VCPU_QUOTA.maxPerMinute,
        this.#rate + SANDBOX_VCPU_QUOTA.rampPerMinute * minutes
      );
      this.#saturatedAt = now;
    } else if (now - this.#saturatedAt >= SANDBOX_VCPU_QUOTA.holdMs) {
      // The API decays gradually after the hold; restarting is the safe lower bound.
      this.#rate = SANDBOX_VCPU_QUOTA.startPerMinute;
      this.#unprobed = true;
    }
    this.#tokens = Math.min(this.#tokens, this.#rate);
  }
}

const sandboxVcpuPacer = new VcpuPacer();

export type VcpuQuotaSnapshot = {
  /** Create POSTs sent, including the ones rejected with a 429. */
  requests: number;
  created: number;
  rateLimited: number;
  allocatedVcpus: number;
  /** Most vCPUs allocated in any 60s window. */
  peakVcpusPerMinute: number;
  /** First to last successful create. */
  allocationSpanMs: number;
  /** `X-RateLimit-Limit` on the first create response: the rate the run started at. */
  firstLimit?: number;
  highestLimit?: number;
  averagePacerWaitMs: number;
  longestPacerWaitMs: number;
};

/** Tracks what a run asked of the vCPU allocation quota, for the end-of-run report. */
export class VcpuQuotaStats {
  readonly #allocations: { at: number; vcpus: number }[] = [];
  #requests = 0;
  #rateLimited = 0;
  #pacerWaitMs = 0;
  #longestPacerWaitMs = 0;
  #firstLimit: number | undefined;
  #highestLimit: number | undefined;

  /** Records one create POST: its outcome, its quota limit header, and its pacer wait. */
  record(event: {
    status: number;
    vcpus: number;
    limit?: number;
    pacerWaitMs: number;
  }): void {
    this.#requests += 1;
    this.#pacerWaitMs += event.pacerWaitMs;
    this.#longestPacerWaitMs = Math.max(
      this.#longestPacerWaitMs,
      event.pacerWaitMs
    );
    if (event.status === 429) this.#rateLimited += 1;
    if (event.status >= 200 && event.status < 300) {
      this.#allocations.push({ at: Date.now(), vcpus: event.vcpus });
    }
    // Same range check as the pacer: anything else is another quota's header.
    const { limit } = event;
    if (
      limit !== undefined &&
      limit >= 1 &&
      limit <= SANDBOX_VCPU_QUOTA.maxPerMinute
    ) {
      this.#firstLimit ??= limit;
      this.#highestLimit = Math.max(this.#highestLimit ?? 0, limit);
    }
  }

  snapshot(): VcpuQuotaSnapshot {
    const allocations = this.#allocations;
    let peak = 0;
    let windowVcpus = 0;
    let oldest = 0;
    for (const allocation of allocations) {
      windowVcpus += allocation.vcpus;
      while (allocation.at - (allocations[oldest]?.at ?? 0) >= 60_000) {
        windowVcpus -= allocations[oldest]?.vcpus ?? 0;
        oldest += 1;
      }
      peak = Math.max(peak, windowVcpus);
    }
    const first = allocations[0];
    const last = allocations.at(-1);
    return {
      requests: this.#requests,
      created: allocations.length,
      rateLimited: this.#rateLimited,
      allocatedVcpus: allocations.reduce((sum, { vcpus }) => sum + vcpus, 0),
      peakVcpusPerMinute: peak,
      allocationSpanMs: first && last ? last.at - first.at : 0,
      firstLimit: this.#firstLimit,
      highestLimit: this.#highestLimit,
      averagePacerWaitMs: this.#requests
        ? this.#pacerWaitMs / this.#requests
        : 0,
      longestPacerWaitMs: this.#longestPacerWaitMs,
    };
  }
}

const sandboxVcpuStats = new VcpuQuotaStats();

/** Share of create POSTs rejected with a 429 above which the run gets a warning. */
const RATE_LIMITED_WARNING_FRACTION = 0.1;

/** True when enough creates were rejected that pacing isn't tracking the real quota. */
export function isRateLimitedTooOften(snapshot: VcpuQuotaSnapshot): boolean {
  return (
    snapshot.rateLimited > RATE_LIMITED_WARNING_FRACTION * snapshot.requests
  );
}

/** One row per metric, shared by the log line and the step summary table. */
export function vcpuQuotaReport(
  snapshot: VcpuQuotaSnapshot
): [string, string][] {
  const seconds = (ms: number) => `${(ms / 1_000).toFixed(1)}s`;
  const perMinute = (value: number | undefined) =>
    value === undefined ? 'not reported' : `${value} vCPUs/min`;
  return [
    ['Sandboxes created', String(snapshot.created)],
    ['vCPUs allocated', String(snapshot.allocatedVcpus)],
    ['First to last create', seconds(snapshot.allocationSpanMs)],
    ['Peak allocation rate', perMinute(snapshot.peakVcpusPerMinute)],
    ['Quota limit at start', perMinute(snapshot.firstLimit)],
    ['Highest quota limit', perMinute(snapshot.highestLimit)],
    [
      'Creates rate limited (429)',
      `${snapshot.rateLimited} of ${snapshot.requests}`,
    ],
    ['Average pacer wait', seconds(snapshot.averagePacerWaitMs)],
    ['Longest pacer wait', seconds(snapshot.longestPacerWaitMs)],
  ];
}

/** Logs the run's quota usage, and adds it to the job summary in GitHub Actions. */
function reportVcpuQuota(snapshot: VcpuQuotaSnapshot): void {
  if (snapshot.requests === 0) return;
  const rows = vcpuQuotaReport(snapshot);
  console.log(
    `SANDBOX QUOTA ${rows.map(([name, value]) => `${name}: ${value}`).join('; ')}`
  );
  if (isRateLimitedTooOften(snapshot)) {
    const message = `${snapshot.rateLimited} of ${snapshot.requests} sandbox creates were rate limited (429), so pacing isn't tracking Vercel's vCPU quota. Check for other projects using the team's quota or a changed limit.`;
    console.warn(
      process.env.GITHUB_ACTIONS ? `::warning::${message}` : message
    );
  }
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  try {
    appendFileSync(
      summaryPath,
      [
        '### Vercel Sandbox vCPU quota',
        '',
        '| Metric | Value |',
        '|---|---|',
        ...rows.map(([name, value]) => `| ${name} | ${value} |`),
        '',
        '',
      ].join('\n')
    );
  } catch (error) {
    console.warn(`Could not write the job summary: ${errorMessage(error)}`);
  }
}

/**
 * Paces Sandbox.create() under the team's vCPU allocation quota and retries
 * through any 429s that still get through, e.g. from other projects' usage.
 * The SDK's own retry gives up after ~3 attempts or a >20s Retry-After,
 * which isn't enough to ride out a large burst, so this layer takes over
 * with a much bigger budget and honors the same Retry-After header.
 */
async function createSandbox(
  label: string,
  vcpus: number,
  createOptions: Parameters<typeof Sandbox.create>[0]
): Promise<Sandbox> {
  const baseFetch = createOptions?.fetch ?? globalThis.fetch;
  // Sits under the SDK's retry, so its re-POSTs are paced too.
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (!isSandboxCreateRequest(input, init)) return baseFetch(input, init);
    const queuedAt = Date.now();
    await sandboxVcpuPacer.acquire(vcpus);
    const pacerWaitMs = Math.max(0, Date.now() - queuedAt);
    let response: Response;
    try {
      response = await baseFetch(input, init);
    } catch (error) {
      sandboxVcpuPacer.abandon();
      // No response, so no status: counted as a request, not as a create or a 429.
      sandboxVcpuStats.record({ status: 0, vcpus, pacerWaitMs });
      throw error;
    }
    const limit = getHeaderNumber(response.headers, 'X-RateLimit-Limit');
    sandboxVcpuPacer.sync(
      response.status,
      limit,
      getHeaderNumber(response.headers, 'X-RateLimit-Remaining')
    );
    sandboxVcpuStats.record({
      status: response.status,
      vcpus,
      limit,
      pacerWaitMs,
    });
    return response;
  };
  const attempt = () => Sandbox.create({ ...createOptions, fetch });
  try {
    return await pRetry(attempt, {
      retries: 12,
      minTimeout: 0,
      shouldRetry: ({ error, attemptNumber }) =>
        isRetryableSandboxCreateError(error, attemptNumber),
      onFailedAttempt: async ({ error, attemptNumber, retriesLeft }) => {
        const retrying =
          retriesLeft > 0 &&
          isRetryableSandboxCreateError(error, attemptNumber);
        if (isUnrecognizedSandboxCreateError(error)) {
          console.warn(
            `${label} sandbox create hit an unrecognized error type (capped at ${UNKNOWN_ERROR_RETRY_LIMIT} attempts) - consider adding it to isRetryableSandboxCreateError: ${errorMessage(error)}`
          );
        }
        const retryAfter = getRetryAfterMs(error);
        // Jitter so on top of server's `Retry-After` so concurrent pairs hitting
        // the same rate limit don't all retry in lockstep.
        const wait = retryAfter
          ? retryAfter * (1 + Math.random() * 0.4)
          : Math.min(2 ** attemptNumber * 1_000, 20_000) *
            (0.8 + Math.random() * 0.4);
        console.warn(
          `${label} sandbox create attempt ${attemptNumber} failed${retrying ? `, retrying in ${Math.round(wait / 1_000)}s` : ', not retrying'}: ${errorMessage(error)}`
        );
        if (retrying) await sleep(wait);
      },
    });
  } catch (error) {
    // AbortError stops any pRetry call it bubbles through, so this also
    // keeps runPairs' outer retry from re-attempting a doomed sandbox create.
    if (isTerminalSandboxCreateError(error) && error instanceof Error) {
      throw new AbortError(error);
    }
    throw error;
  }
}

const UNKNOWN_ERROR_RETRY_LIMIT = 2;

const NETWORK_ERROR_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
]);

/**
 * Detects a real network fault surfaced through fetch's TypeError wrapper.
 * https://nodejs.org/api/errors.html#nodejs-error-codes
 */
function isNetworkError(error: unknown): boolean {
  return (
    error instanceof TypeError &&
    error.cause instanceof Error &&
    'code' in error.cause &&
    NETWORK_ERROR_CODES.has(String(error.cause.code))
  );
}

/**
 * Based on the SDK's retry policy for API responses (429s and 5xx):
 * https://github.com/vercel/sandbox/blob/bf2bc66003fc89cf07a1346a7ea63951747cbec6/packages/vercel-sandbox/src/api-client/with-retry.ts#L10-L17
 *
 * Other known network faults get the full retry budget. Anything unrecognized
 * gets a few retries and warning on job since we can't tell if it's transient.
 */
export function isRetryableSandboxCreateError(
  error: unknown,
  attemptNumber: number
): boolean {
  if (error instanceof APIError) {
    const { status } = error.response;
    return status === 429 || status >= 500;
  }
  if (isNetworkError(error)) return true;
  return attemptNumber <= UNKNOWN_ERROR_RETRY_LIMIT;
}

/** True for a non-APIError that isn't a known network error. */
function isUnrecognizedSandboxCreateError(error: unknown): boolean {
  return !(error instanceof APIError) && !isNetworkError(error);
}

/** True when no amount of retrying at any level could fix this. */
export function isTerminalSandboxCreateError(error: unknown): boolean {
  return error instanceof APIError && !isRetryableSandboxCreateError(error, 1);
}

/** Matches the SDK's `POST {baseUrl}/v2/sandboxes` and `/v3/sandboxes`. */
function isSandboxCreateRequest(
  input: Parameters<typeof globalThis.fetch>[0],
  init: Parameters<typeof globalThis.fetch>[1]
): boolean {
  const url = input instanceof Request ? input.url : input.toString();
  const method = init?.method ?? (input instanceof Request ? input.method : '');
  return (
    method.toUpperCase() === 'POST' &&
    /\/v\d+\/sandboxes$/.test(new URL(url).pathname)
  );
}

/**
 * Reads the Sandbox API's Retry-After header (seconds), converted to milliseconds.
 * The SDK's own retry layer reads the same header on 429s:
 * https://github.com/vercel/sandbox/blob/bf2bc66003fc89cf07a1346a7ea63951747cbec6/packages/vercel-sandbox/src/api-client/with-retry.ts#L56
 */
function getRetryAfterMs(error: unknown): number | undefined {
  if (!(error instanceof APIError)) return undefined;
  const seconds = getHeaderNumber(error.response.headers, 'Retry-After');
  return seconds && seconds > 0 ? seconds * 1_000 : undefined;
}

function getHeaderNumber(headers: Headers, name: string): number | undefined {
  const value = headers.get(name);
  if (!value) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Runs a detached command, streams logs best-effort, and waits for its exit code. */
async function runSandboxCommand(
  sandbox: Sandbox,
  label: string,
  step: string,
  options: SandboxCommandOptions,
  logOutput = false
): Promise<void> {
  const command = await sandbox.runCommand({
    ...options,
    detached: true,
  });
  const result = await pRetry(() => command.wait(), {
    retries: 5,
    factor: 2,
    minTimeout: 1_000,
    maxTimeout: 10_000,
    onFailedAttempt: ({ error, attemptNumber }) => {
      console.warn(
        `${label} ${step} wait failed (attempt ${attemptNumber}): ${errorMessage(error)}`
      );
    },
  });
  if (result.exitCode === 0) {
    if (logOutput) {
      const output = await result.output('both').catch(() => '');
      if (output.trim()) process.stdout.write(`${label} ${output}`);
    }
    return;
  }

  const output = await result.output('both').catch(() => '');
  throw new SandboxCommandError(step, result.exitCode, output);
}

// Agent workspaces can contain filenames upload-artifact rejects, and one bad
// name fails the whole artifact, so only the workspace stays tarred until
// publish-results. Framework-owned result.json travels separately.
// https://github.com/actions/toolkit/blob/193fa46c20fde8b0ed54194bc08b841c78c0776d/packages/artifact/src/internal/upload/path-and-artifact-name-validation.ts#L10-L20
export interface PendingResult {
  partialPath: string;
  finalPath: string;
}

/**
 * downloadResults requires an archive even when the eval exports no workspace.
 */
export function packWorkspaceScript(workspaceDir: string, archivePath: string) {
  return (
    `if [ -d '${workspaceDir}' ]; then ` +
    `tar --exclude='*/node_modules' -czf '${archivePath}' -C '${workspaceDir}' .; ` +
    `else tar -czf '${archivePath}' -T /dev/null; fi`
  );
}

export async function downloadResults(
  sandbox: Pick<Sandbox, 'downloadFile'>,
  pair: EvalPair,
  run: number,
  outputDir: string,
  repoRoot = ''
): Promise<PendingResult> {
  const destination = join(
    outputDir,
    artifactDirectory(pair),
    pair.eval_id,
    `run-${run}`
  );
  const result = join(destination, 'result.json');
  const workspace = join(destination, 'workspace.tgz');
  // Download to a `.partial` file so we don't treat an incomplete streamed
  // download as complete and fail publish-results.
  // https://github.com/vercel/sandbox/blob/bf2bc66003fc89cf07a1346a7ea63951747cbec6/packages/vercel-sandbox/src/session.ts#L624-L635
  const resultPartial = `${result}.partial`;
  const workspacePartial = `${workspace}.partial`;
  const resultDownloaded = await sandbox.downloadFile(
    {
      path: join(
        repoRoot,
        `results/${pair.eval_suite}/${pair.experiment}/${pair.eval_id}/run-${run}/result.json`
      ),
    },
    { path: resultPartial },
    { mkdirRecursive: true }
  );
  if (!resultDownloaded) throw new Error('result.json was missing');
  // Spark workspaces and binary sessions can contain project credentials.
  if (pair.eval_suite !== 'spark') {
    const workspaceDownloaded = await sandbox.downloadFile(
      { path: '/tmp/eval-workspace.tgz' },
      { path: workspacePartial },
      { mkdirRecursive: true }
    );
    if (!workspaceDownloaded) throw new Error('workspace archive was missing');
    renameSync(workspacePartial, workspace);
    // Missing for agents without a `sessionDir` (e.g. ai-sdk).
    await sandbox.downloadFile(
      {
        path: `results/${pair.eval_suite}/${pair.experiment}/${pair.eval_id}/run-${run}/session-archive.tar.gz`,
      },
      { path: join(destination, 'session-archive.tar.gz') },
      { mkdirRecursive: true }
    );
  }
  console.log(`${jobLabel(pair, run)} results downloaded to ${destination}`);
  return { partialPath: resultPartial, finalPath: result };
}

/** Adds controller metadata before exposing result.json as complete. */
export function finalizeResult(
  pendingResult: PendingResult,
  sandboxUsage?: SandboxUsage
): void {
  if (sandboxUsage) {
    const parsed: unknown = JSON.parse(
      readFileSync(pendingResult.partialPath, 'utf8')
    );
    const result = rawEvalResultSchema.parse(parsed);
    writeFileSync(
      pendingResult.partialPath,
      JSON.stringify({ ...result, sandboxUsage }, null, 2)
    );
  }
  renameSync(pendingResult.partialPath, pendingResult.finalPath);
}

type StoppedSession = SandboxUsage &
  Pick<Awaited<ReturnType<Sandbox['stop']>>, 'status'>;

interface CleanupSandbox {
  name: string;
  stop: () => Promise<StoppedSession>;
  delete: () => Promise<unknown>;
}

/** Stops and deletes a Sandbox, returning any metered usage reported at stop. */
export async function cleanupSandbox(
  sandbox: CleanupSandbox,
  label: string
): Promise<SandboxUsage | undefined> {
  let stopped: StoppedSession | undefined;
  try {
    // When shutdown is slow, stop() resolves after ~15s with `status: "stopping"`
    // and no duration, CPU, or network https://github.com/vercel/sandbox/issues/350
    // Repeat calls are safe https://vercel.com/docs/sandbox/sdk-reference#sandbox.stop
    const deadline = Date.now() + 60_000;
    stopped = await sandbox.stop();
    while (
      (stopped.status === 'stopping' || stopped.status === 'snapshotting') &&
      Date.now() < deadline
    ) {
      await sleep(1_000);
      stopped = await sandbox.stop();
    }
    console.log(`${label} sandbox ${sandbox.name} stopped`);
  } catch (error) {
    console.warn(`${label} sandbox stop failed: ${errorMessage(error)}`);
  }
  try {
    await sandbox.delete();
    console.log(`${label} sandbox ${sandbox.name} deleted`);
  } catch (error) {
    console.warn(`${label} sandbox delete failed: ${errorMessage(error)}`);
  }
  if (stopped === undefined) return undefined;
  const usage = sandboxUsageSchema.parse(stopped);
  if (usage.activeCpuDurationMs === undefined) {
    console.warn(
      `${label} sandbox ${sandbox.name} (${stopped.status}) usage has no CPU, duration, or network`
    );
  }
  return usage;
}

const SHUTDOWN_STOP_TIMEOUT_MS = 30_000;
const FORCE_EXIT_AFTER_MS = 2_000;

const liveSandboxes = new Set<CleanupSandbox>();
const pendingCreates = new Set<Promise<void>>();
let shutdownStartedAt: number | undefined;

/** Registers a sandbox so a shutdown signal can stop it. */
export function trackSandbox(sandbox: CleanupSandbox): void {
  liveSandboxes.add(sandbox);
}

/**
 * Runs a sandbox create so shutdown can see it while in flight; a sandbox that
 * resolves after shutdown began is stopped at once instead of being returned.
 */
export async function createTrackedSandbox<T extends CleanupSandbox>(
  create: () => Promise<T>
): Promise<T> {
  if (shutdownStartedAt !== undefined) {
    throw new AbortError('shutdown in progress');
  }
  const inFlight = create().then(async (sandbox) => {
    if (shutdownStartedAt === undefined) {
      trackSandbox(sandbox);
      return sandbox;
    }
    await cleanupSandbox(sandbox, '[shutdown]');
    throw new AbortError('shutdown began while the sandbox was being created');
  });
  const settled = inFlight.then(
    () => undefined,
    () => undefined
  );
  pendingCreates.add(settled);
  void settled.finally(() => pendingCreates.delete(settled));
  return inFlight;
}

/** Stops and deletes every tracked sandbox and waits for in-flight creates, giving up after the timeout. */
export async function stopLiveSandboxes(
  timeoutMs = SHUTDOWN_STOP_TIMEOUT_MS
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  try {
    await Promise.race([
      Promise.all([
        Promise.allSettled([...pendingCreates]),
        Promise.allSettled(
          [...liveSandboxes].map(async (sandbox) => {
            await cleanupSandbox(sandbox, '[shutdown]');
            liveSandboxes.delete(sandbox);
          })
        ),
      ]),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Clears shutdown state and tracked sandboxes. */
export function resetShutdownStateForTests(): void {
  liveSandboxes.clear();
  pendingCreates.clear();
  shutdownStartedAt = undefined;
}

/** Installs SIGINT/SIGTERM handlers that stay attached and return a function that removes them. */
export function installShutdownHandlers(): () => void {
  const installed: Array<[NodeJS.Signals, () => void]> = [];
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
      void stopLiveSandboxes().finally(() => process.exit(code));
    };
    process.on(signal, handler);
    installed.push([signal, handler]);
  }
  return () => {
    for (const [signal, handler] of installed) {
      process.removeListener(signal, handler);
    }
  };
}

/** Parses and validates the pair list supplied by GitHub Actions. */
export function parsePairs(value: string): EvalPair[] {
  const json: unknown = JSON.parse(value);
  if (!Array.isArray(json) || json.length === 0) {
    throw new Error('--pairs-json must be a non-empty JSON array');
  }
  const parsed = z.array(evalPairSchema).safeParse(json);
  if (!parsed.success) {
    throw new Error(
      'each pair must contain eval_id, experiment, and eval_suite strings'
    );
  }
  return parsed.data;
}

/** Returns an environment variable or a useful configuration error. */
function requireEnv(name: string, hint: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set: ${hint}`);
  return value;
}

type VercelCredentials = ReturnType<typeof vercelCredentialsFromEnv>;

/** Returns explicit credentials because the SDK does not infer all local vars. */
function vercelCredentialsFromEnv(): {
  token: string;
  teamId: string;
  projectId: string;
} {
  return {
    token: requireEnv('VERCEL_TOKEN', 'missing Vercel token'),
    teamId: requireEnv('VERCEL_TEAM_ID', 'missing Vercel team ID'),
    projectId: requireEnv('VERCEL_PROJECT_ID', 'missing Vercel project ID'),
  };
}

/** Allows all traffic and injects each configured provider key on its domain. */
export function brokeredNetworkPolicy(): NetworkPolicy {
  const allow: Record<string, NetworkPolicyRule[]> = { '*': [] };
  for (const { name, domain, headers } of BROKERED_KEYS) {
    const key = process.env[name];
    if (!key) continue;
    // Pins Host so domain fronting can't send the key to another virtual host.
    // https://vercel.com/docs/sandbox/concepts/firewall#http-and-https
    allow[domain] = [
      { transform: [{ headers: { host: domain, ...headers(key) } }] },
    ];
  }
  return { allow };
}

/** Builds the sandbox `.env` from key placeholders and CLI channel pins. An explicit pin wins over process.env. */
export function agentEnvironment(pins: Record<string, string> = {}): string {
  const lines: string[] = [];
  for (const { name, placeholder } of BROKERED_KEYS) {
    if (process.env[name]) {
      lines.push(`${name}=${placeholder ?? BROKERED_KEY_PLACEHOLDER}`);
    }
  }
  for (const name of FORWARDED_ENV_NAMES) {
    const value = pins[name] ?? process.env[name];
    if (value) lines.push(`${name}=${value}`);
  }
  return lines.join('\n');
}

/** Converts the origin remote into a Vercel-compatible HTTPS clone URL. */
function repositoryUrl(): string {
  return execFileSync('git', ['remote', 'get-url', 'origin'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .trim()
    .replace(/^git@github\.com:/, 'https://github.com/');
}

/** Reads the checked-out commit used when no explicit revision is supplied. */
function currentRevision(): string {
  return execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: ROOT,
    encoding: 'utf8',
  }).trim();
}

/** Builds the stable per-pair directory expected by the publish job. */
function artifactDirectory(pair: EvalPair): string {
  return `raw-results-${pair.eval_suite}__${pair.experiment}__${pair.eval_id}`;
}

/** Formats a pair consistently in interleaved controller output. */
function pairLabel(pair: EvalPair): string {
  return `[${pair.experiment} x ${pair.eval_id}]`;
}

function jobLabel(pair: EvalPair, run: number): string {
  return `[${pair.experiment} x ${pair.eval_id} run ${run}]`;
}

/** Produces a unique dashboard-safe Sandbox name. */
function sandboxName(pair: EvalPair, run: number): string {
  const suffix = Math.random().toString(36).slice(2, 8);
  return `${tagValue(pair.experiment).slice(0, 30)}--${tagValue(pair.eval_id).slice(0, 40)}--r${run}--${suffix}`;
}

/** Sanitizes metadata for Sandbox names and tags. */
export function tagValue(value: string): string {
  return value
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, '-')
    .slice(0, 64);
}

const apiErrorBodySchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});

/** Converts unknown thrown values into readable diagnostics. */
function errorMessage(error: unknown): string {
  if (error instanceof APIError) {
    const body = apiErrorBodySchema.safeParse(error.json);
    const detail = body.success
      ? `${body.data.error.code}: ${body.data.error.message}`
      : error.message;
    return `HTTP ${error.response.status} ${detail}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/** Keeps retry notices readable when the final summary carries full output. */
function firstLine(value: string): string {
  return value.split('\n', 1)[0] ?? value;
}

/** Parses CLI inputs and starts the controller. */
async function main(): Promise<void> {
  const rawArgs = process.argv.slice(2).filter((arg) => arg !== '--');
  const pairsValue = readFlag(rawArgs, 'pairs-json') ?? process.env.EVAL_PAIRS;
  if (!pairsValue) throw new Error('--pairs-json or EVAL_PAIRS is required');

  const options: RunnerOptions = {
    pairs: parsePairs(pairsValue),
    revision: readFlag(rawArgs, 'revision') ?? currentRevision(),
    repoUrl: readFlag(rawArgs, 'repo-url') ?? repositoryUrl(),
    outputDir: resolve(
      ROOT,
      readFlag(rawArgs, 'output-dir') ?? 'results/downloaded'
    ),
    runs: positiveInteger(readFlag(rawArgs, 'runs') ?? '2', 'runs'),
    timeoutSec: positiveInteger(
      readFlag(rawArgs, 'timeout-sec') ?? '720',
      'timeout-sec'
    ),
    concurrency: positiveInteger(
      readFlag(rawArgs, 'concurrency') ?? '4',
      'concurrency'
    ),
    vcpus: positiveInteger(readFlag(rawArgs, 'vcpus') ?? '4', 'vcpus'),
  };

  console.log(
    `${options.pairs.length} pair(s), concurrency=${options.concurrency}, runs=${options.runs}, timeout=${options.timeoutSec}s, revision=${options.revision.slice(0, 8)}`
  );
  for (const pair of options.pairs) console.log(`PLAN ${pairLabel(pair)}`);
  if (rawArgs.includes('--dry-run')) return;
  installShutdownHandlers();
  await runPairs(options);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error) => {
    console.error(errorMessage(error));
    process.exitCode = 1;
  });
}
