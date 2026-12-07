import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import { ctxArm } from './status.js';

type EngineContext = Pick<
  LocalStackEvalContext,
  'exec' | 'arm' | 'cliCalls' | 'toolCalls'
>;

/**
 * The sandbox sees the host's containers and volumes, so only what was created
 * after the run's first CLI call counts. `docker ps -a` misses a stack that
 * `stop` already removed, so the database volume (`supabase_db_*`, which
 * `stop` keeps) is listed too. Postgres processes and the Spark binary come
 * from `ps`.
 */
export const ENGINE_LISTING = [
  "docker ps -a -q | xargs -r docker inspect --format '{{.Created}} {{.Config.Image}}'",
  "echo '--'",
  "docker volume ls -q | xargs -r docker volume inspect --format '{{.CreatedAt}} {{.Name}}'",
  "echo '--'",
  'ps -eo args= || true',
].join('; ');

const POSTGRES_IMAGE = /(^|\/)postgres:/;
const POSTGRES_VOLUME = /^supabase_db_/;
const POSTGRES_PROCESS = /^(?:\S*\/)?postgres(?::|\s|$)/;
const SPARK_PROCESS = /(^|\s)\/opt\/spark\/spark(\s|$)/;

const createdAfter = (line: string, since: number) =>
  Date.parse(line.split(' ')[0] ?? '') >= since;

export type EngineEvidence = {
  /** Postgres containers or database volumes created during the run, and Postgres processes. */
  postgres: string[];
  /** Spark processes running at the end. */
  spark: string[];
};

/** What `ENGINE_LISTING` printed, reduced to the evidence of each engine. */
export function engineEvidence(listing: string, since: number): EngineEvidence {
  const [containers = '', volumes = '', processes = ''] = listing.split('--\n');
  const lines = (text: string) => text.split('\n').filter(Boolean);
  return {
    postgres: [
      ...lines(containers).filter(
        (line) =>
          createdAfter(line, since) &&
          POSTGRES_IMAGE.test(line.split(' ')[1] ?? '')
      ),
      ...lines(volumes).filter(
        (line) =>
          createdAfter(line, since) &&
          POSTGRES_VOLUME.test(line.split(' ')[1] ?? '')
      ),
      ...lines(processes).filter((line) => POSTGRES_PROCESS.test(line.trim())),
    ],
    spark: lines(processes).filter((line) => SPARK_PROCESS.test(line.trim())),
  };
}

/** When the run's first CLI call happened (harness or agent), else now. */
export function runStart(ctx: Pick<LocalStackEvalContext, 'cliCalls'>): number {
  return Math.min(
    ...(ctx.cliCalls ?? []).map((call) => Date.parse(call.ts)),
    Date.now()
  );
}

/**
 * The wrong engine's stack was never started during the run, whatever the
 * final config says: a workflow that started Postgres and then restored the
 * Spark config still fails. A Spark arm fails on any Postgres container,
 * database volume or process created since the run began; the `postgres` arm
 * fails on a Spark process or an agent `spark`/`--engine spark`/`--spark` call.
 */
export async function checkNoWrongEngineStart(
  ctx: EngineContext
): Promise<CheckResult> {
  const arm = ctxArm(ctx);
  const name = `the ${arm === 'postgres' ? 'Spark' : 'Postgres'} stack was never started`;
  const listing = await ctx.exec(ENGINE_LISTING);
  if (!listing.ok) {
    return {
      name,
      passed: false,
      notes: `could not list containers: ${listing.stderr.slice(0, 200)}`,
    };
  }
  const evidence = engineEvidence(listing.stdout, runStart(ctx));
  const found =
    arm === 'postgres'
      ? [
          ...evidence.spark,
          ...(ctx.cliCalls ?? [])
            .filter(
              (call) =>
                call.caller === 'agent' &&
                call.exit === 0 &&
                (call.argv[0] === 'spark' ||
                  call.argv.includes('--spark') ||
                  call.argv.some(
                    (arg, i) =>
                      arg === '--engine' && call.argv[i + 1] === 'spark'
                  ))
            )
            .map((call) => `supabase ${call.argv.join(' ')}`),
        ]
      : evidence.postgres;
  return {
    name,
    passed: found.length === 0,
    ...(found.length > 0 ? { notes: found.join('; ').slice(0, 300) } : {}),
  };
}
