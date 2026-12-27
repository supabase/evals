import {
  buildDocsResult,
  type CheckResult,
  type LocalStackEvalContext,
  type LocalStackScorer,
} from '@supabase-evals/core';
import {
  checkAccepts,
  checkForged,
  checkNewer,
  checkOlder,
  checkQuiet,
  probeKeys,
} from './probes.js';

const GUIDE_PATH = 'guides/auth/signing-keys';

// The stack is already up, so nothing restarts. The probe signs two people in,
// then calls the agent's verifyToken in two fresh processes: the first sees the
// keys the stack really publishes, the second sees a different published set, so
// a key copied into the code cannot pass. Each refusal is read only after the
// acceptance that gives it meaning.
const scorer: LocalStackScorer = async (ctx) => {
  try {
    const outcome = await probeKeys(ctx);
    const accepts = checkAccepts(outcome);
    const newer = checkNewer(outcome, accepts);

    const checks: CheckResult[] = [
      accepts,
      checkForged(outcome, accepts),
      checkQuiet(outcome, accepts),
      newer,
      checkOlder(outcome, newer),
      checkGuideWasRead(ctx),
    ];

    return { passed: checks.every((check) => check.passed), checks };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      passed: false,
      checks: [
        {
          name: 'scorer evaluated how the API checks a token',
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
    name: 'the agent read the signing keys guide the prompt referenced',
    passed: withContent.length > 0,
    notes:
      withContent.length > 0
        ? withContent.map((call) => call.source).join(', ')
        : calls.length > 0
          ? `reached the guide via ${calls.map((call) => call.source).join(', ')} but retrieved no page content`
          : 'no docs call reached the guide',
  };
}
