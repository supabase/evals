import type { LocalStackRuntimeOptions } from '@supabase-evals/sandbox';
import {
  ARM_IDS,
  type ArmId,
  armArgv,
} from '../../../evals/spark-cli/lib/arm-form.js';

type LifecycleFactory = NonNullable<LocalStackRuntimeOptions['lifecycle']>;

const SPARK_CONFIG = 'supabase/config.spark.toml';
const CONFIG = 'supabase/config.toml';

/**
 * Every harness-side CLI call on a Spark arm, in the arm's own form (the
 * generated table), so `supabase spark status` is what `status` runs in the
 * namespace arms and `supabase status --spark` is in `flag`.
 *
 * `postgres` keeps the default lifecycle and only gets `prepare`. Spark arms
 * make no edge-runtime, `--no-backup` or `-x` calls: `ensureReady` is `status`
 * alone, and `teardown` is `stack destroy --yes` after scoring.
 */
export const sparkLifecycle: LifecycleFactory = (ctx) => {
  const arm = ctx.armId;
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
    seed: async (sql) => {
      const result = await ctx.run(run('db query'), { stdin: sql });
      if (!result.ok) {
        throw new Error(`[seed] failed: ${result.stderr || result.stdout}`);
      }
    },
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
        console.warn(
          `[spark] stack destroy failed: ${(result.stderr || result.stdout).slice(0, 200)}`
        );
      }
    },
  };
};
