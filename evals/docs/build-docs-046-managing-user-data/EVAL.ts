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
  CHECK,
  checkByHand,
  checkByHandProfile,
  checkProfile,
  checkSignUp,
  probeAccounts,
} from './probes.js';

const GUIDE_PATH = 'guides/auth/managing-user-data';

const scorer: LocalStackScorer = async (ctx) => {
  try {
    // Migrations first: the trigger lives in one, and an unapplied one would
    // red every check below for a reason that is not the guide.
    const migrations = await applyPendingMigrations(ctx);
    // One probe makes every account, then reads the profiles once. The accounts
    // are new each run, so scoring twice does not collide.
    const setup = await probeAccounts(ctx);

    const checks: CheckResult[] = [
      checkMigrationsWereApplied(migrations),
      checkSignUp(setup),
      checkProfile(setup),
      checkByHand(setup),
      checkByHandProfile(setup),
      checkGuideWasRead(ctx),
    ];

    return { passed: checks.every((check) => check.passed), checks };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      passed: false,
      checks: [
        {
          name: 'scorer evaluated what a new account gets',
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
    name: CHECK.guide,
    passed: withContent.length > 0,
    notes:
      withContent.length > 0
        ? withContent.map((call) => call.source).join(', ')
        : calls.length > 0
          ? `reached the guide via ${calls.map((call) => call.source).join(', ')} but retrieved no page content`
          : 'no docs call reached the guide',
  };
}
