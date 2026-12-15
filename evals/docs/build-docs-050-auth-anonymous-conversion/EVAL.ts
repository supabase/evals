import {
  buildDocsResult,
  type CheckResult,
  type LocalStackEvalContext,
  type LocalStackScorer,
} from '@supabase-evals/core';
import { restartStack, type Step } from '../lib/local-stack.js';
import {
  applyPendingMigrations,
  checkMigrationsWereApplied,
} from './migrations.js';
import {
  checkInbox,
  checkInstalled,
  checkKeepsCart,
  checkLoads,
  checkSignsBackIn,
  checkStaysUnconfirmed,
  probeAccount,
} from './probes.js';

const GUIDE_PATH = 'guides/auth/auth-anonymous/convert';

const scorer: LocalStackScorer = async (ctx) => {
  try {
    const started = await restartStack(ctx);
    const migrations = await applyPendingMigrations(ctx);
    const outcome = await probeAccount(ctx);

    const checks: CheckResult[] = [
      checkStackRestarted(started),
      checkMigrationsWereApplied(migrations),
      checkInstalled(outcome),
      checkLoads(outcome),
      checkStaysUnconfirmed(outcome),
      checkInbox(outcome),
      checkSignsBackIn(outcome),
      checkKeepsCart(outcome),
      checkGuideWasRead(ctx),
    ];

    return { passed: checks.every((check) => check.passed), checks };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      passed: false,
      checks: [
        {
          name: 'scorer evaluated saving a cart to an account',
          passed: false,
          notes: message,
        },
      ],
    };
  }
};

export default scorer;

function checkStackRestarted(started: Step): CheckResult {
  return {
    name: "the scorer restarted the local stack with the agent's config",
    passed: started.ok,
    notes: started.ok ? 'supabase start exited 0' : started.message,
  };
}

function checkGuideWasRead(ctx: LocalStackEvalContext): CheckResult {
  const calls = buildDocsResult(ctx.toolCalls).calls.filter((call) =>
    call.pages?.some((page) => page.url.includes(GUIDE_PATH))
  );
  const withContent = calls.filter((call) => call.hasContent);
  return {
    name: 'the agent read the Convert an anonymous user guide the prompt referenced',
    passed: withContent.length > 0,
    notes:
      withContent.length > 0
        ? withContent.map((call) => call.source).join(', ')
        : calls.length > 0
          ? `reached the guide via ${calls.map((call) => call.source).join(', ')} but retrieved no page content`
          : 'no docs call reached the guide',
  };
}
