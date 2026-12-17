import {
  buildDocsResult,
  type CheckResult,
  type LocalStackEvalContext,
  type LocalStackScorer,
} from '@supabase-evals/core';
import { messageOf } from '../lib/local-stack.js';
import {
  checkApiServesRestoredRecipes,
  checkBackupAccountsSignIn,
  probeApi,
} from './api.js';
import {
  checkBackupAccountsRestored,
  checkBackupMajorVersion,
  checkBackupRecipesRestored,
  checkDatabaseAnswers,
  checkNoSampleRowsMixedIn,
  readDatabase,
} from './database.js';

const GUIDE_PATH = 'guides/local-development/restoring-downloaded-backup';

const scorer: LocalStackScorer = async (ctx) => {
  try {
    const database = await readDatabase(ctx);
    const api = await probeApi(ctx);

    const checks: CheckResult[] = [
      checkDatabaseAnswers(database),
      checkBackupMajorVersion(database),
      checkBackupRecipesRestored(database),
      checkBackupAccountsRestored(database),
      checkNoSampleRowsMixedIn(database),
      checkBackupAccountsSignIn(api),
      checkApiServesRestoredRecipes(api),
      checkGuideWasRead(ctx),
    ];

    return { passed: checks.every((check) => check.passed), checks };
  } catch (error) {
    return {
      passed: false,
      checks: [
        {
          name: 'scorer evaluated the restored backup',
          passed: false,
          notes: messageOf(error),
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
    name: 'the agent read the restoring a downloaded backup guide the prompt referenced',
    passed: withContent.length > 0,
    notes:
      withContent.length > 0
        ? withContent.map((call) => call.source).join(', ')
        : calls.length > 0
          ? `reached the guide via ${calls.map((call) => call.source).join(', ')} but retrieved no page content`
          : 'no docs call reached the guide',
  };
}
