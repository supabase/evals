import type { LocalStackScorer } from '@supabase-evals/core';

export function staticScore(
  name: string,
  browserCheck: string
): LocalStackScorer {
  return async ({ runVitest }) => {
    const result = await runVitest();
    if (!result.passed && !result.failed) {
      throw new Error(`${name} tests did not run. Inspect the Vitest report.`);
    }
    const passed = result.ok && result.exitCode === 0 && result.failed === 0;
    const notes = [
      `${result.passed} passed, ${result.failed} failed. ${browserCheck}`,
      ...(result.failures ?? []).map((failure) => failure.split('\n')[0]),
    ].join('\n');
    return { passed, checks: [{ name, passed, notes }] };
  };
}
