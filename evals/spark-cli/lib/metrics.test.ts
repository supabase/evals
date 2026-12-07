import type {
  LocalStackEvalContext,
  ToolCallRecord,
} from '@supabase-evals/core';
import { describe, expect, it } from 'vitest';
import { bypassedCli, pathMetrics } from './metrics.js';

const shell = (command: string) =>
  ({
    tool: { toolName: 'Bash' },
    body: { command },
    command,
  }) as unknown as ToolCallRecord;
const read = (path: string) =>
  ({
    tool: { toolName: 'Read' },
    body: { file_path: path },
    path,
  }) as unknown as ToolCallRecord;

describe('bypassedCli', () => {
  it('sees the Spark binary and the database file, not CLI calls', () => {
    expect(
      bypassedCli({
        toolCalls: [shell('/opt/spark/spark db query "select 1"')],
      })
    ).toBe(true);
    expect(
      bypassedCli({
        toolCalls: [shell('sqlite3 .supabase/spark/data.db .tables')],
      })
    ).toBe(true);
    expect(
      bypassedCli({ toolCalls: [read('/workspace/supabase/.spark/main.db')] })
    ).toBe(true);
    expect(
      bypassedCli({
        toolCalls: [
          shell('supabase spark db query "select 1"'),
          shell('supabase db reset'),
        ],
      })
    ).toBe(false);
  });

  it('is recorded next to the call metrics and never fails', () => {
    const ctx = {
      arm: { id: 'inplace' },
      cliCalls: [],
      toolCalls: [shell('/opt/spark/spark status')],
    } as unknown as LocalStackEvalContext;
    const checks = pathMetrics(ctx, ['db query']);
    expect(checks.map((check) => [check.name, check.notes])).toEqual([
      ['metric: bypassedCli', 'true'],
      ['metric: ran db query', 'false'],
    ]);
    expect(checks.every((check) => check.passed)).toBe(true);
  });
});
