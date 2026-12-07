import type { MatrixBudget } from './spec.js';
import type { Block } from './plan.js';

export type AttemptOutcome = 'pass' | 'fail' | 'infra_error';

export type ExecuteOptions = {
  blocks: readonly Block[];
  budget: MatrixBudget;
  /** Epoch ms the run started (before arm builds, which count toward the wall budget). */
  startedAt: number;
  now?: () => number;
  /** Final outcome already on disk for this arm, from an earlier session of the same run id. */
  recorded: (block: Block, armId: string) => AttemptOutcome | undefined;
  /** Attempts already spent on this arm in earlier sessions. */
  priorAttempts: (block: Block, armId: string) => number;
  /** Attempts already spent across the run in earlier sessions. */
  attemptsUsed: number;
  runAttempt: (
    block: Block,
    armId: string,
    attempt: number
  ) => Promise<AttemptOutcome>;
};

export type ExecuteResult = {
  attemptsUsed: number;
  /** Set when a budget stopped the run before every planned attempt. */
  stoppedBy?: 'maxRuns' | 'maxWallMinutes';
};

/**
 * Runs every block's arms in order. Admission: no attempt starts once
 * `maxWallMinutes` or `maxRuns` is reached; one already running finishes.
 * An `infra_error` is retried up to `retries` times, and each retry counts
 * toward `maxRuns`. A blocked or failed arm leaves its block incomplete.
 */
export async function executeBlocks(
  options: ExecuteOptions
): Promise<ExecuteResult> {
  const now = options.now ?? Date.now;
  const deadline = options.startedAt + options.budget.maxWallMinutes * 60_000;
  let attemptsUsed = options.attemptsUsed;
  for (const block of options.blocks) {
    for (const armId of block.arms) {
      const recorded = options.recorded(block, armId);
      if (recorded === 'pass' || recorded === 'fail') continue;
      let attempt = options.priorAttempts(block, armId);
      while (attempt <= options.budget.retries) {
        if (attemptsUsed >= options.budget.maxRuns) {
          return { attemptsUsed, stoppedBy: 'maxRuns' };
        }
        if (now() >= deadline) {
          return { attemptsUsed, stoppedBy: 'maxWallMinutes' };
        }
        attempt += 1;
        attemptsUsed += 1;
        const outcome = await options.runAttempt(block, armId, attempt);
        if (outcome !== 'infra_error') break;
      }
    }
  }
  return { attemptsUsed };
}

/**
 * How one attempt ended. `infra_error`: setup, scoring or teardown threw, the
 * agent process died from a signal the harness's timeout didn't send, or the
 * agent timed out before its first tool call.
 */
export function classifyAttempt(attempt: {
  threw: boolean;
  passed?: boolean;
  stoppedReason?: string;
  agentExitCode?: number | null;
  toolCallCount?: number;
  /** Agent turn time against its timeout, to tell a kill from the harness's own. */
  agentRunMs?: number;
  timeoutSec?: number;
}): AttemptOutcome {
  if (attempt.threw) return 'infra_error';
  const exit = attempt.agentExitCode;
  const beforeTimeout =
    attempt.agentRunMs !== undefined &&
    attempt.timeoutSec !== undefined &&
    attempt.agentRunMs < attempt.timeoutSec * 1000;
  // 124 is coreutils `timeout`'s own TERM; any other signal exit inside the
  // time limit came from outside the harness.
  if (typeof exit === 'number' && exit > 128 && beforeTimeout) {
    return 'infra_error';
  }
  if (attempt.stoppedReason === 'timeout' && attempt.toolCallCount === 0) {
    return 'infra_error';
  }
  return attempt.passed ? 'pass' : 'fail';
}
