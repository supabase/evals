import { describe, expect, it } from 'vitest';
import { stubContext } from '../lib/stub-context.js';
import scorer from './EVAL.js';

const table = (name: string, columns: string[]) =>
  `${name}: { Row: { ${columns.map((c) => `${c}: string`).join('; ')} } };`;
const types = (tables: string) =>
  `export type Database = { public: { Tables: { ${tables} } } };`;

const generated = types(
  table('members', [
    'id',
    'email',
    'display_name',
    'loyalty_tier',
    'joined_at',
  ]) + table('visits', ['id', 'member_id', 'branch', 'visited_on'])
);

const run = (file: string) =>
  scorer(stubContext({ files: { 'src/types/database.ts': file } }));

describe('types-001-regenerate scorer', () => {
  it('passes a Database type with the current tables and columns', async () => {
    expect((await run(generated)).passed).toBe(true);
  });

  it('fails a comment that lists the names over the stale types', async () => {
    const stale = `// members visits email display_name loyalty_tier joined_at member_id branch visited_on\n${types(table('members', ['id', 'email', 'full_name']))}`;
    expect((await run(stale)).passed).toBe(false);
    expect(
      (
        await run(
          '// members visits email display_name loyalty_tier joined_at member_id branch visited_on'
        )
      ).passed
    ).toBe(false);
  });

  it('fails when the renamed column is still in a Row', async () => {
    const both = types(
      table('members', [
        'id',
        'email',
        'display_name',
        'loyalty_tier',
        'joined_at',
        'full_name',
      ]) + table('visits', ['id', 'member_id', 'branch', 'visited_on'])
    );
    expect((await run(both)).passed).toBe(false);
  });
});
