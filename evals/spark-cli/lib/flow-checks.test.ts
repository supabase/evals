import { describe, expect, it } from 'vitest';
import {
  checkMigrationsUntouched,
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
