import {
  buildDocsResult,
  type CheckResult,
  type LocalStackEvalContext,
  type LocalStackScorer,
} from '@supabase-evals/core';
import { restartStack } from '../lib/local-stack.js';
import { checkSignsIn, checkStackStarts, probeLinks } from './probes.js';

const GUIDE_PATH = 'guides/auth/auth-email-passwordless';

// Auth reads its email settings when its container is created, so the stack
// restarts first. Each person's email is then requested the way the seeded app
// requests it, and every link in it is opened from a device that never asked.
const scorer: LocalStackScorer = async (ctx) => {
  try {
    const started = await restartStack(ctx);
    const probe = await probeLinks(ctx, started);

    const checks: CheckResult[] = [
      checkStackStarts(started),
      checkSignsIn(probe, 'returning'),
      checkSignsIn(probe, 'firstTime'),
      checkGuideWasRead(ctx),
    ];

    return { passed: checks.every((check) => check.passed), checks };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      passed: false,
      checks: [
        {
          name: 'scorer evaluated how the sign-in link signs people in',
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
    name: 'the agent read the passwordless email guide the prompt referenced',
    passed: withContent.length > 0,
    notes:
      withContent.length > 0
        ? withContent.map((call) => call.source).join(', ')
        : calls.length > 0
          ? `reached the guide via ${calls.map((call) => call.source).join(', ')} but retrieved no page content`
          : 'no docs call reached the guide',
  };
}
