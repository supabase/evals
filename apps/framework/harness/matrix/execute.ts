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
  runAttempt: (
    block: Block,
    armId: string,
    attempt: number
  ) => Promise<AttemptOutcome>;
};

export type ExecuteResult = {
  /** Every attempt this session ran, retries included. */
  attemptsUsed: number;
  /** Set when a budget stopped the run before every planned attempt. */
  stoppedBy?: 'maxRuns' | 'maxWallMinutes';
};

/**
 * Runs every block's arms in order. A block is admitted only whole: its
 * unrecorded arms must fit under `maxRuns` (planned attempts, counting each
 * arm's first attempt and not its retries) and, at `attemptTimeoutMinutes`
 * each, before `maxWallMinutes`. An admitted block always finishes, so no
 * paid attempt is dropped half-way through its block. An `infra_error` is
 * retried up to `retries` times. A blocked or failed arm leaves its block
 * incomplete.
 */
export async function executeBlocks(
  options: ExecuteOptions
): Promise<ExecuteResult> {
  const now = options.now ?? Date.now;
  const deadline = options.startedAt + options.budget.maxWallMinutes * 60_000;
  const estimateMs = options.budget.attemptTimeoutMinutes * 60_000;
  let attemptsUsed = 0;
  let planned = 0;
  for (const block of options.blocks) {
    for (const armId of block.arms) {
      if (options.priorAttempts(block, armId) > 0) planned += 1;
    }
  }
  for (const block of options.blocks) {
    const open = block.arms.filter((armId) => {
      const recorded = options.recorded(block, armId);
      return recorded !== 'pass' && recorded !== 'fail';
    });
    if (open.length === 0) continue;
    const fresh = open.filter(
      (armId) => options.priorAttempts(block, armId) === 0
    ).length;
    if (planned + fresh > options.budget.maxRuns) {
      return { attemptsUsed, stoppedBy: 'maxRuns' };
    }
    if (now() + open.length * estimateMs > deadline) {
      return { attemptsUsed, stoppedBy: 'maxWallMinutes' };
    }
    planned += fresh;
    for (const armId of open) {
      let attempt = options.priorAttempts(block, armId);
      while (attempt <= options.budget.retries) {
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
 * Settles with `work`, or with `capped` once `capMs` pass first. `work` is not
 * cancelled: `settled` resolves when it finally ends, so the caller can wait
 * for its cleanup before starting anything else.
 */
export async function withAttemptCap<T>(
  work: Promise<T>,
  capMs: number
): Promise<
  { capped: false; value: T } | { capped: true; settled: Promise<void> }
> {
  let timer: NodeJS.Timeout | undefined;
  const cap = new Promise<'capped'>((resolve) => {
    timer = setTimeout(() => resolve('capped'), capMs);
  });
  try {
    const first = await Promise.race([work.then((value) => ({ value })), cap]);
    if (first === 'capped') {
      return {
        capped: true,
        settled: work.then(
          () => undefined,
          () => undefined
        ),
      };
    }
    return { capped: false, value: first.value };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * How one attempt ended. `infra_error`: setup, scoring or teardown threw, the
 * agent process died from a signal the harness's timeout didn't send, or the
 * agent timed out or exited with an error before its first tool call.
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
  const failedToStart =
    attempt.stoppedReason === 'timeout' ||
    attempt.stoppedReason?.startsWith('error');
  if (failedToStart && attempt.toolCallCount === 0) return 'infra_error';
  return attempt.passed ? 'pass' : 'fail';
}
