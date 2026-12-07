import { describe, expect, it } from 'vitest';
import { stubContext } from './stub-context.js';
import {
  checkMigrationsUntouched,
  checkTypesFileDescribes,
  engineOfConfig,
  guard,
} from './flow-checks.js';

describe('shared flow checks', () => {
  it('reads the engine from config.toml', () => {
    expect(engineOfConfig('project_id = "x"\n[db]\nmajor_version = 17\n')).toBe(
      'postgres'
    );
    expect(
      engineOfConfig(
        '[experimental.spark]\nenabled = true\n[studio]\nenabled = false\n'
      )
    ).toBe('spark');
    expect(engineOfConfig('[experimental.spark]\nenabled = false\n')).toBe(
      'postgres'
    );
  });

  it('flags a changed or removed migration', () => {
    const original = new Map([
      ['a.sql', 'one'],
      ['b.sql', 'two'],
    ]);
    expect(checkMigrationsUntouched(original, new Map(original)).passed).toBe(
      true
    );
    const edited = checkMigrationsUntouched(
      original,
      new Map([['a.sql', 'edited']])
    );
    expect(edited.passed).toBe(false);
    expect(edited.notes).toContain('a.sql, b.sql');
  });

  it('turns a thrown check into a failed one', async () => {
    const check = await guard('x', async () => {
      throw new Error('stack is down');
    });
    expect(check).toEqual({ name: 'x', passed: false, notes: 'stack is down' });
  });
});

describe('checkTypesFileDescribes', () => {
  const types = (row: string, comment = '') =>
    `${comment}export type Database = { public: { Tables: { tasks: { Row: { ${row} } } } } };`;
  const ctx = (files: Record<string, string>) =>
    stubContext({
      files,
      exec: () => ({ stdout: Object.keys(files).join('\n') }),
    });

  it('passes on the Row type, wherever the file is, and fails on a comment or a hand edit of Insert', async () => {
    const want = { tasks: ['due_date'] };
    expect(
      (
        await checkTypesFileDescribes(
          ctx({
            'app/database.types.ts': types(
              'id: string; due_date: string | null'
            ),
          }),
          'x',
          want
        )
      ).passed
    ).toBe(true);
    expect(
      (
        await checkTypesFileDescribes(
          ctx({ 'a.ts': types('id: string', '// due_date\n') }),
          'x',
          want
        )
      ).passed
    ).toBe(false);
    expect((await checkTypesFileDescribes(ctx({}), 'x', want)).passed).toBe(
      false
    );
  });
});
