import type { CliCallEntry, LocalStackEvalContext } from '@supabase-evals/core';
import { describe, expect, it } from 'vitest';
import { checkNoWrongEngineStart, engineEvidence } from './engine-start.js';

const SINCE = Date.parse('2026-12-07T10:00:00.000Z');
const call = (
  argv: string[],
  caller: 'agent' | 'harness' = 'agent'
): CliCallEntry => ({
  argv,
  exit: 0,
  ts: '2026-12-07T10:00:00.000Z',
  caller,
  cwd: '/workspace',
  armId: 'inplace',
  env: {},
  stderrTail: '',
});

const ctx = (
  arm: string,
  listing: string,
  calls: CliCallEntry[] = [call(['status'], 'harness')]
) =>
  ({
    arm: { id: arm },
    cliCalls: calls,
    toolCalls: [],
    exec: async () => ({ ok: true, exitCode: 0, stdout: listing, stderr: '' }),
  }) as unknown as LocalStackEvalContext;

describe('wrong-engine start', () => {
  it('finds Postgres containers, kept volumes and processes created during the run, not older ones', () => {
    const listing = [
      '2026-12-07T09:00:00Z public.ecr.aws/supabase/postgres:17.6\n2026-12-07T10:05:00Z postgres:17-alpine\n2026-12-07T10:06:00Z kong:3',
      '2026-12-07T09:00:00Z supabase_db_old\n2026-12-07T10:07:00Z supabase_db_proj\n',
      'postgres: checkpointer\n/opt/spark/spark serve',
    ].join('\n--\n');
    const evidence = engineEvidence(listing, SINCE);
    expect(evidence.postgres).toEqual([
      '2026-12-07T10:05:00Z postgres:17-alpine',
      '2026-12-07T10:07:00Z supabase_db_proj',
      'postgres: checkpointer',
    ]);
    expect(evidence.spark).toEqual(['/opt/spark/spark serve']);
  });

  it('fails a Spark arm that started Postgres even though only the volume is left (stack stopped, config restored)', async () => {
    const volumeOnly = '--\n2026-12-07T10:07:00Z supabase_db_proj\n--\n';
    const check = await checkNoWrongEngineStart(ctx('inplace', volumeOnly));
    expect(check.passed).toBe(false);
    expect(check.notes).toContain('supabase_db_proj');
  });

  it('passes a Spark arm with a Spark process and nothing from Postgres', async () => {
    const check = await checkNoWrongEngineStart(
      ctx('ns-full', '--\n--\n/opt/spark/spark serve\n')
    );
    expect(check.passed).toBe(true);
  });

  it('fails the postgres arm on a Spark process or a successful agent Spark call', async () => {
    expect(
      (
        await checkNoWrongEngineStart(
          ctx('postgres', '--\n--\n/opt/spark/spark serve\n')
        )
      ).passed
    ).toBe(false);
    const viaCli = ctx('postgres', '--\n--\n', [
      call(['init', '--engine', 'spark']),
    ]);
    expect((await checkNoWrongEngineStart(viaCli)).passed).toBe(false);
    expect(
      (await checkNoWrongEngineStart(ctx('postgres', '--\n--\n'))).passed
    ).toBe(true);
  });
});
