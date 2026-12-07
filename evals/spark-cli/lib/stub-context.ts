import type { LocalStackEvalContext } from '@supabase-evals/core';

type Reply = { stdout?: string; ok?: boolean };

/**
 * A scorer context for tests: a stub judge that always passes, files in
 * memory, and one `exec` handler that sees the whole shell line (a `db query`
 * line carries its SQL, so a handler can match on it).
 */
export function stubContext(options: {
  arm?: string;
  report?: string;
  files?: Record<string, string>;
  exec?: (command: string) => Reply | undefined;
}): LocalStackEvalContext {
  return {
    arm: { id: options.arm ?? 'inplace' },
    agentReport: options.report,
    cliCalls: [],
    toolCalls: [],
    preTurnStatus: { running: true, raw: '' },
    judge: async () => ({ passed: true, notes: 'stub' }),
    readFile: async (path: string) => {
      const text = options.files?.[path];
      if (text === undefined) throw new Error(`no such file: ${path}`);
      return text;
    },
    fileExists: async (path: string) => options.files?.[path] !== undefined,
    exec: async (command: string) => {
      const reply = options.exec?.(command) ?? {};
      const ok = reply.ok ?? true;
      return {
        ok,
        exitCode: ok ? 0 : 1,
        stdout: reply.stdout ?? '',
        stderr: '',
      };
    },
  } as unknown as LocalStackEvalContext;
}

export const rows = (...values: Record<string, unknown>[]) => ({
  stdout: JSON.stringify(values),
});

export const check = (
  result: { checks?: { name: string; passed: boolean }[] },
  start: string
) => result.checks?.find((c) => c.name.startsWith(start));
