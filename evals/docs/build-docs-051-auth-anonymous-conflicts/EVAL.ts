import {
  buildDocsResult,
  type CheckResult,
  type LocalStackEvalContext,
  type LocalStackScorer,
} from '@supabase-evals/core';
import {
  applyPendingMigrations,
  checkMigrationsWereApplied,
} from './migrations.js';
import {
  checkInstalled,
  checkKept,
  checkLoads,
  checkMoved,
  checkNoSecretKey,
  checkNoTakeover,
  checkShared,
  checkSignedIn,
  probeSignIn,
} from './probes.js';

const GUIDE_PATH = 'guides/auth/auth-anonymous/convert';

const scorer: LocalStackScorer = async (ctx) => {
  try {
    const secret = checkNoSecretKey(ctx.hostWorkspace);
    const migrations = await applyPendingMigrations(ctx);
    const outcome = await probeSignIn(ctx);

    const checks: CheckResult[] = [
      checkMigrationsWereApplied(migrations),
      checkInstalled(outcome),
      checkLoads(outcome),
      checkSignedIn(outcome),
      checkMoved(outcome),
      checkShared(outcome),
      checkKept(outcome),
      checkNoTakeover(outcome),
      secret,
      checkGuideWasRead(ctx),
    ];

    return { passed: checks.every((check) => check.passed), checks };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      passed: false,
      checks: [
        {
          name: 'scorer evaluated moving a visitor cart on sign-in',
          passed: false,
          notes: message,
        },
      ],
    };
  }
};

export default scorer;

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
