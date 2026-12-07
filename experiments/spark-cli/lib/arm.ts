import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LocalStackRuntimeOptions } from '@supabase-evals/sandbox';
import { ARM_IDS, type ArmId } from '../../../evals/spark-cli/lib/arm-form.js';
import { EVAL_ENV } from '../../cli/lib/eval-env.js';
import { sparkLifecycle } from './spark-lifecycle.js';

const here = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(here, '../../..');

/** Where the Linux Spark binary appears in the sandbox. */
export const SPARK_SANDBOX_PATH = '/opt/spark/spark';
/** Where the oracle's `sb.sh` appears, in oracle runs only. */
export const SB_SANDBOX_PATH = '/opt/oracle/sb.sh';

const ARMS_FILE = join(REPO_ROOT, 'specs/arms.local.json');
const DEFAULT_SPARK_BIN = join(
  homedir(),
  'spark-surface-eval/out/spark-linux-arm64'
);

type ArmsFile = Record<string, { cliRepoPath: string; commitSha?: string }>;

function readArms(): ArmsFile {
  if (!existsSync(ARMS_FILE)) return {};
  return JSON.parse(readFileSync(ARMS_FILE, 'utf8')) as ArmsFile;
}

/**
 * The `localStackRuntime` options for one arm: its CLI clone (from
 * `specs/arms.local.json`, git-ignored, written by the arm builds), the Linux
 * Spark binary at `/opt/spark/spark`, the same environment in every arm, and
 * the Spark lifecycle. `oracle` runs also get `sb.sh` at `/opt/oracle/sb.sh`.
 *
 * Experiments are loaded by listings too, so a missing arms file does not
 * throw here: the clone path then points at a place that does not exist, and
 * the run fails on it by name rather than falling back to another CLI.
 */
export function sparkArm(
  armId: ArmId,
  options: { oracle?: boolean } = {}
): LocalStackRuntimeOptions {
  if (!(ARM_IDS as readonly string[]).includes(armId)) {
    throw new Error(`unknown arm ${JSON.stringify(armId)}`);
  }
  const entry = readArms()[armId];
  const sparkBin = process.env.SPARK_LINUX_BIN || DEFAULT_SPARK_BIN;
  return {
    armId,
    cliRepoPath:
      entry?.cliRepoPath ??
      `/nonexistent/${armId}-missing-in-specs-arms.local.json`,
    lifecycle: sparkLifecycle,
    // Spark's `start` rejects the Postgres `-x` list a scenario's `services:` becomes.
    ...(armId === 'postgres' ? {} : { excludeServices: false }),
    extraMounts: {
      [sparkBin]: SPARK_SANDBOX_PATH,
      ...(options.oracle
        ? { [join(REPO_ROOT, 'evals/spark-cli/lib/sb.sh')]: SB_SANDBOX_PATH }
        : {}),
    },
    env: {
      ...EVAL_ENV,
      SUPABASE_EXPERIMENTAL_SPARK_EXECUTABLE: SPARK_SANDBOX_PATH,
    },
  };
}
