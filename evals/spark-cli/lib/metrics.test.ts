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

  it('sees interpreter one-liners and SQLite side files', () => {
    const bypass = (command: string) =>
      bypassedCli({ toolCalls: [shell(command)] });
    expect(
      bypass(
        `python3 -c "import sqlite3; sqlite3.connect('/w/.spark/spark.db')"`
      )
    ).toBe(true);
    expect(bypass('cat supabase/.spark/spark.db-log | head')).toBe(true);
    expect(bypass(`python3 -c "print(1)"`)).toBe(false);
    expect(bypass('node -e "console.log(process.env.PORT)"')).toBe(false);
  });

  it('only counts what is executed or opened, not what is named', () => {
    const bypass = (command: string) =>
      bypassedCli({ toolCalls: [shell(command)] });
    expect(bypass('which supabase psql sqlite3; supabase --version')).toBe(
      false
    );
    expect(bypass("rg --files -g '*.db' -g '!x.sqlite' | head")).toBe(false);
    expect(bypass('ls .spark')).toBe(false);
    expect(bypass('command -v sqlite3 && echo "use sqlite3 x.db"')).toBe(false);
    expect(bypass('echo hi # sqlite3 a.db')).toBe(false);
    expect(bypass('cat <<EOF > notes.md\nsqlite3 a.db\nEOF')).toBe(false);
    expect(bypass("sqlite3 .spark/db.sqlite 'select 1'")).toBe(true);
    expect(bypass('/opt/spark/spark --version')).toBe(true);
    expect(bypass('$SUPABASE_EXPERIMENTAL_SPARK_EXECUTABLE status')).toBe(true);
    expect(bypass('cat x.db')).toBe(true);
    expect(bypass('ls x.db | head; sudo env A=1 tursodb')).toBe(true);
    expect(bypass('bash -c "sqlite3 a.db"')).toBe(true);
    expect(bypass('supabase spark status && cat .spark/main')).toBe(true);
  });

  it('is keyed by name for ScoreResult.metrics', () => {
    const ctx = {
      arm: { id: 'inplace' },
      cliCalls: [],
      toolCalls: [shell('/opt/spark/spark status')],
    } as unknown as LocalStackEvalContext;
    expect(pathMetrics(ctx, ['db query'])).toEqual({
      bypassedCli: true,
      'ran:db query': false,
    });
  });
});
