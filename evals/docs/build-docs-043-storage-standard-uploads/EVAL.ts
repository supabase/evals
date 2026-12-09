import {
  buildDocsResult,
  type CheckResult,
  type LocalStackEvalContext,
  type LocalStackScorer,
} from '@supabase-evals/core';
import { messageOf } from '../lib/local-stack.js';
import {
  applyPendingMigrations,
  checkMigrationsWereApplied,
} from './migrations.js';
import { notRun, PROBE_CHECKS, runProbes } from './probes.js';
import {
  checkNoFullAccessKey,
  installDependencies,
  readStack,
  type Stack,
} from './stack.js';

const GUIDE_PATH = 'guides/storage/uploads/standard-uploads';

const scorer: LocalStackScorer = async (ctx) => {
  try {
    const stack = await readStack(ctx).then(
      (value): { stack: Stack } => ({ stack: value }),
      (error: unknown) => ({ failure: messageOf(error) })
    );
    const noFullAccessKey = checkNoFullAccessKey(
      ctx.hostWorkspace,
      'stack' in stack ? stack.stack : undefined
    );
    const migrations = await applyPendingMigrations(ctx);
    const installed = await installDependencies(ctx);

    const probes = !('stack' in stack)
      ? PROBE_CHECKS.map((name) => notRun(name, stack.failure))
      : !installed.passed
        ? PROBE_CHECKS.map((name) =>
            notRun(name, 'the dependencies did not install')
          )
        : await runProbes(ctx, stack.stack);

    const checks: CheckResult[] = [
      checkMigrationsWereApplied(migrations),
      installed,
      ...probes,
      noFullAccessKey,
      checkGuideWasRead(ctx),
    ];

    return { passed: checks.every((check) => check.passed), checks };
  } catch (error) {
    return {
      passed: false,
      checks: [
        {
          name: 'scorer evaluated attaching and replacing a resume',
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
    name: 'the agent read the Standard Uploads guide the prompt referenced',
    passed: withContent.length > 0,
    notes:
      withContent.length > 0
        ? withContent.map((call) => call.source).join(', ')
        : calls.length > 0
          ? `reached the guide via ${calls.map((call) => call.source).join(', ')} but retrieved no page content`
          : 'no docs call reached the guide',
  };
}
