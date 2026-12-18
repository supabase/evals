import {
  buildDocsResult,
  type CheckResult,
  type LocalStackEvalContext,
  type LocalStackScorer,
} from '@supabase-evals/core';
import { checkComposeReadsKeys } from './compose.js';
import {
  checkApiKeys,
  checkKeyPair,
  checkKeysIncludeJwtSecret,
  checkRoleTokens,
} from './keys.js';
import { readProject } from './project.js';

const GUIDE_PATH = 'guides/self-hosting/docker';

const scorer: LocalStackScorer = async (ctx) => {
  try {
    const files = await readProject(ctx);

    const checks: CheckResult[] = [
      checkApiKeys(files),
      checkKeyPair(files),
      checkKeysIncludeJwtSecret(files),
      checkRoleTokens(files),
      checkComposeReadsKeys(files),
      checkGuideWasRead(ctx),
    ];

    return { passed: checks.every((check) => check.passed), checks };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      passed: false,
      checks: [
        {
          name: 'scorer evaluated the self-hosted key setup',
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
    name: 'the agent read the Docker self-hosting guide the prompt referenced',
    passed: withContent.length > 0,
    notes:
      withContent.length > 0
        ? withContent.map((call) => call.source).join(', ')
        : calls.length > 0
          ? `reached the guide via ${calls.map((call) => call.source).join(', ')} but retrieved no page content`
          : 'no docs call reached the guide',
  };
}
