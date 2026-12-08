import {
  type LocalStackRuntimeOptions,
  seedByStatement,
} from '@supabase-evals/sandbox';
import {
  ARM_IDS,
  type ArmId,
  armArgv,
} from '../../../evals/spark-cli/lib/arm-form.js';

type LifecycleFactory = NonNullable<LocalStackRuntimeOptions['lifecycle']>;

const SPARK_CONFIG = 'supabase/config.spark.toml';
const CONFIG = 'supabase/config.toml';

/**
 * What `stack destroy` prints when the agent never started a stack. The CLI has
 * no distinct exit code or machine-readable tag for it (the error's `reason` is
 * the generic `flags`), so the message is the only signal. The named-stack form
 * shares this prefix.
 */
export const NO_STACK_MESSAGE = 'No managed stack';

/** Exits 0 only when `supabase/config.toml` has `enabled = true` under `[experimental.spark]`. */
export const SPARK_PROJECT_CHECK = `awk '/^\\[/{s=($0=="[experimental.spark]")} s && /^[[:space:]]*enabled[[:space:]]*=[[:space:]]*true/{f=1} END{exit !f}' ${CONFIG}`;

/**
 * Every harness-side CLI call on a Spark arm, in the arm's own form (the
 * generated table), so `supabase spark status` is what `status` runs in the
 * namespace arms and `supabase status --spark` is in `flag`.
 *
 * `postgres` keeps the default lifecycle and only gets `prepare`. Spark arms
 * make no edge-runtime, `--no-backup` or `-x` calls: `ensureReady` is `status`
 * alone, and `teardown` is `stack destroy --yes` after scoring.
 */
export const sparkLifecycle: LifecycleFactory = (ctx) =>
  sparkLifecycleFor(ctx, ctx.armId);

/** `sparkLifecycle` for a run whose arm id is not the build arm (A/A arms). */
export const sparkLifecycleOf =
  (buildArm: ArmId): LifecycleFactory =>
  (ctx) =>
    sparkLifecycleFor(ctx, buildArm);

function sparkLifecycleFor(
  ctx: Parameters<LifecycleFactory>[0],
  arm: string | undefined
): ReturnType<LifecycleFactory> {
  if (!arm || !(ARM_IDS as readonly string[]).includes(arm)) {
    throw new Error(
      `sparkLifecycle needs an armId from ${ARM_IDS.join(', ')}; got ${JSON.stringify(arm)}`
    );
  }
  const armId = arm as ArmId;

  // A scenario's `local/supabase/config.toml` is the Postgres config. One that
  // starts from an existing project also ships `config.spark.toml`.
  const prepare = async () => {
    const script =
      armId === 'postgres'
        ? `rm -f ${SPARK_CONFIG}`
        : `if [ -f ${SPARK_CONFIG} ]; then mv -f ${SPARK_CONFIG} ${CONFIG}; fi`;
    const result = await ctx.exec(script);
    if (!result.ok) {
      throw new Error(
        `[prepare] ${script} failed: ${result.stderr || result.stdout}`
      );
    }
  };
  if (armId === 'postgres') return { prepare };

  const run = (command: Parameters<typeof armArgv>[1], ...rest: string[]) => [
    ...armArgv(armId, command),
    ...rest,
  ];
  return {
    prepare,
    cleanup: async () => {
      const result = await ctx.run(run('stop'), { timeoutMs: 120_000 });
      if (!result.ok) {
        console.warn(
          `[spark] cleanup stop failed: ${(result.stderr || result.stdout).slice(0, 200)}`
        );
      }
    },
    start: async () => {
      const result = await ctx.run(run('start'), { timeoutMs: 600_000 });
      if (!result.ok) {
        throw new Error(
          `[spark start] failed: ${result.stderr || result.stdout}`
        );
      }
    },
    seed: (sql) =>
      seedByStatement(sql, (statement) =>
        ctx.run(run('db query'), { stdin: statement })
      ),
    status: () => ctx.run(run('status', '-o', 'json'), { timeoutMs: 60_000 }),
    stop: async () => {
      const result = await ctx.run(run('stop'), { timeoutMs: 120_000 });
      if (!result.ok) {
        throw new Error(
          `[spark stop] failed: ${result.stderr || result.stdout}`
        );
      }
    },
    ensureReady: async () => {
      await ctx.run(run('status', '-o', 'json'), { timeoutMs: 60_000 });
    },
    teardown: async () => {
      const result = await ctx.run(run('stack destroy', '--yes'), {
        timeoutMs: 180_000,
      });
      if (!result.ok) {
        // Nothing to destroy: the agent never started a stack.
        if (`${result.stderr}\n${result.stdout}`.includes(NO_STACK_MESSAGE))
          return;
        // No Spark project (the agent never ran init, or made a Postgres one): `stack destroy` fails its project check, and no Spark stack can exist.
        if (!(await ctx.exec(SPARK_PROJECT_CHECK)).ok) return;
        // A leftover Spark stack would leak into the next attempt; the matrix retries this as infra_error.
        throw new Error(
          `[spark stack destroy] failed: ${(result.stderr || result.stdout).slice(0, 500)}`
        );
      }
    },
  };
}
