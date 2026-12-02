import {
  isStagingConfigured,
  sweepStagingProjects,
} from '@supabase-evals/core';
import { positiveInteger, readFlag } from './cli-args.js';

/** Runs the staging sweep for the given CLI args and returns the process exit code. */
export async function runStagingSweep(
  rawArgs: string[],
  env: NodeJS.ProcessEnv = process.env
): Promise<number> {
  const runId = readFlag(rawArgs, 'run-id');
  const olderThanFlag = readFlag(rawArgs, 'older-than-minutes');
  const olderThanMinutes =
    olderThanFlag === undefined
      ? undefined
      : positiveInteger(olderThanFlag, 'older-than-minutes');
  if (runId === undefined && olderThanMinutes === undefined) {
    throw new Error('pass --run-id <id> and/or --older-than-minutes <n>');
  }

  if (!isStagingConfigured(env)) {
    console.log('[sweep:staging] staging is not configured; nothing to sweep');
    return 0;
  }

  const { deleted, failed, unmanaged } = await sweepStagingProjects({
    accessToken: env.SUPABASE_EVALS_STAGING_ACCESS_TOKEN as string,
    orgId: env.SUPABASE_EVALS_STAGING_ORG_ID as string,
    runId,
    olderThanMinutes,
  });

  console.log(
    `[sweep:staging] deleted ${deleted.length} project(s)${deleted.length ? `: ${deleted.join(', ')}` : ''}; ${unmanaged.length} unmanaged project(s) left alone`
  );
  for (const { ref, error } of failed) {
    console.error(`[sweep:staging] failed to delete ${ref}: ${error}`);
  }
  return failed.length > 0 ? 1 : 0;
}
