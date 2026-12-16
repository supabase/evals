import type { CheckResult, LocalStackScorer } from '@supabase-evals/core';
import { checkGuideRead } from '../lib/guide-read.js';
import { probe, score } from './probes.js';

// Three tasks, each probed on its own, then one check that the agent read the
// reference file the prompt referenced. Nothing to restart, and nothing here needs a stack.
const scorer: LocalStackScorer = async (ctx) => {
  try {
    const run = await probe(ctx);
    const checks: CheckResult[] = [
      ...score(run),
      checkGuideRead(
        ctx,
        'markdown/reference/middleware.md',
        'the agent read the Middleware SDK reference the prompt referenced'
      ),
    ];
    return { passed: checks.every((check) => check.passed), checks };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      passed: false,
      checks: [
        {
          name: 'scorer evaluated the Middleware SDK reference tasks',
          passed: false,
          notes: message,
        },
      ],
    };
  }
};

export default scorer;
