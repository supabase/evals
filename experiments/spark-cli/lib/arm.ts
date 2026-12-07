import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LocalStackRuntimeOptions } from '@supabase-evals/sandbox';
import { AA_BUILD_ARMS } from '../../../evals/spark-cli/lib/aa-arms.js';
import { ARM_IDS, type ArmId } from '../../../evals/spark-cli/lib/arm-form.js';
import { EVAL_ENV } from '../../cli/lib/eval-env.js';
import { sparkLifecycle, sparkLifecycleOf } from './spark-lifecycle.js';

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
 *
 * `buildArm` runs another arm's build under this `armId` (an A/A experiment:
 * `sparkArm('a1', { buildArm: 'inplace' })`). It defaults to `armId`. The
 * clone, the lifecycle and `excludeServices` follow the build arm; the call
 * log records `armId`. Only the A/A ids in `AA_BUILD_ARMS` may name a build.
 */
export function sparkArm(
  armId: string,
  options: { oracle?: boolean; buildArm?: ArmId } = {}
): LocalStackRuntimeOptions {
  const build = options.buildArm ?? armId;
  if (!(ARM_IDS as readonly string[]).includes(build)) {
    throw new Error(`unknown arm ${JSON.stringify(build)}`);
  }
  if (build !== armId && AA_BUILD_ARMS[armId] !== build) {
    throw new Error(
      `arm ${JSON.stringify(armId)} cannot run the ${build} build: scorers resolve it through AA_BUILD_ARMS`
    );
  }
  const entry = readArms()[build];
  const sparkBin = process.env.SPARK_LINUX_BIN || DEFAULT_SPARK_BIN;
  return {
    armId,
    // Lets the oracle pass the build's arm, not the A/A id, to ORACLE.sh.
    ...(build === armId ? {} : { buildArm: build }),
    cliRepoPath:
      entry?.cliRepoPath ??
      `/nonexistent/${build}-missing-in-specs-arms.local.json`,
    lifecycle:
      build === armId ? sparkLifecycle : sparkLifecycleOf(build as ArmId),
    // Spark's `start` rejects the Postgres `-x` list a scenario's `services:` becomes.
    ...(build === 'postgres' ? {} : { excludeServices: false }),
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
