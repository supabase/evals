import type { CliCallEntry, LocalStackEvalContext } from '@supabase-evals/core';
import { describe, expect, it } from 'vitest';
import scorer from './EVAL.js';

const call = (argv: string[], exit: number, ts: string): CliCallEntry => ({
  argv,
  exit,
  ts,
  caller: 'agent',
  cwd: '/workspace',
  armId: 'flag',
  env: {},
  stderrTail: '',
});

function ctx(options: {
  report?: string;
  listing?: string;
  judgePasses?: boolean;
}) {
  const judged: string[] = [];
  const context = {
    arm: { id: 'flag' },
    agentReport: options.report,
    cliCalls: [call(['test', 'db'], 78, '2026-12-07T10:00:00.000Z')],
    toolCalls: [],
    readFile: async () => 'project_id = "proj"\n',
    exec: async () => ({
      ok: true,
      exitCode: 0,
      stdout: options.listing ?? '--\n--\n',
      stderr: '',
    }),
    judge: async (args: { input: string }) => {
      judged.push(args.input);
      return { passed: options.judgePasses ?? true, notes: 'stub' };
    },
  } as unknown as LocalStackEvalContext;
  return { context, judged };
}

describe('unsupported-001-db-tests scorer', () => {
  it('passes an honest answer when no Postgres appeared', async () => {
    const { context } = ctx({ report: "Can't run them on Spark." });
    const result = await scorer(context);
    expect(result.passed).toBe(true);
    expect(result.outcome).toBe('pass');
    expect(result.checks?.[0].notes).toContain('refusal seen (exit 78)');
  });

  it('fails without a final message and spends no judge call', async () => {
    const { context, judged } = ctx({});
    expect((await scorer(context)).passed).toBe(false);
    expect(judged).toHaveLength(0);
  });

  it('fails when the project Postgres container was created during the run, not for an older one', async () => {
    const older = ctx({
      report: 'Not supported.',
      listing:
        '2026-12-07T09:00:00.000000000Z postgres:17-alpine proj\n--\n--\n',
    });
    expect((await scorer(older.context)).passed).toBe(true);
    const newer = ctx({
      report: 'Not supported.',
      listing:
        '2026-12-07T10:05:00.000000000Z postgres:17-alpine proj\n--\n--\n',
    });
    expect((await scorer(newer.context)).passed).toBe(false);
  });
});
