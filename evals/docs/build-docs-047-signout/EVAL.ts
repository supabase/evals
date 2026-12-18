import {
  buildDocsResult,
  type CheckResult,
  type LocalStackEvalContext,
  type LocalStackScorer,
} from '@supabase-evals/core';
import {
  checkBystander,
  checkEverywhereEnds,
  checkHereEnds,
  checkHereKeeps,
  probeSignOut,
} from './probes.js';

const GUIDE_PATH = 'guides/auth/signout';

const scorer: LocalStackScorer = async (ctx) => {
  try {
    // Both buttons are driven first, each in its own process, and every check
    // reads from what they report. Nothing here writes to the project, so the
    // order only matters inside each probe: the devices are asked whether they
    // can still refresh after the button, never before, because a refresh that
    // works rotates the token.
    const outcome = await probeSignOut(ctx);

    const checks: CheckResult[] = [
      checkHereEnds(outcome),
      checkHereKeeps(outcome),
      checkEverywhereEnds(outcome),
      checkBystander(outcome),
      checkGuideWasRead(ctx),
    ];

    return { passed: checks.every((check) => check.passed), checks };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      passed: false,
      checks: [
        {
          name: 'scorer evaluated what each sign-out button ends',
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
    name: 'the agent read the Signing out guide the prompt referenced',
    passed: withContent.length > 0,
    notes:
      withContent.length > 0
        ? withContent.map((call) => call.source).join(', ')
        : calls.length > 0
          ? `reached the guide via ${calls.map((call) => call.source).join(', ')} but retrieved no page content`
          : 'no docs call reached the guide',
  };
}
