import {
  buildDocsResult,
  type CheckResult,
  type LocalStackEvalContext,
  type LocalStackScorer,
} from '@supabase-evals/core';
import { restartStack, type Step } from '../lib/local-stack.js';
import {
  checkKept,
  checkMoved,
  checkWrongKept,
  probeChange,
} from './change-number.js';
import { checkInstalled, prepareRunner } from './probe-runner.js';
import {
  checkAgain,
  checkLoads,
  checkNewcomer,
  checkReturning,
  checkWrong,
  probeSignIn,
} from './sign-in.js';

const GUIDE_PATH = 'guides/auth/phone-login';

const scorer: LocalStackScorer = async (ctx) => {
  try {
    const started = await restartStack(ctx);
    const runner = await prepareRunner(ctx);
    const signIn = await probeSignIn(runner);
    const change = await probeChange(runner);

    const checks: CheckResult[] = [
      checkStackRestarted(started),
      checkInstalled(runner),
      checkLoads(signIn),
      checkReturning(signIn),
      checkWrong(signIn),
      checkNewcomer(signIn),
      checkAgain(signIn),
      checkKept(change),
      checkWrongKept(change),
      checkMoved(change),
      checkGuideWasRead(ctx),
    ];

    return { passed: checks.every((check) => check.passed), checks };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      passed: false,
      checks: [
        {
          name: 'scorer evaluated phone sign-in and changing a number',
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
    name: 'the agent read the Phone sign-in guide the prompt referenced',
    passed: withContent.length > 0,
    notes:
      withContent.length > 0
        ? withContent.map((call) => call.source).join(', ')
        : calls.length > 0
          ? `reached the guide via ${calls.map((call) => call.source).join(', ')} but retrieved no page content`
          : 'no docs call reached the guide',
  };
}
