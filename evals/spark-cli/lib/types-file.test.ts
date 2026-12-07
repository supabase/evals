import { describe, expect, it } from 'vitest';
import { databaseRows, missingColumns } from './types-file.js';

const generated = `
export type Json = string | number | boolean | null;
export type Database = {
  public: {
    Tables: {
      tasks: {
        Row: { id: string; due_date: string | null; title: string };
        Insert: { id?: string; due_date?: string | null };
        Update: { id?: string };
        Relationships: [];
      };
    };
    Views: { [_ in never]: never };
  };
};
`;

describe('databaseRows', () => {
  it('reads the Row columns of each table', () => {
    expect(databaseRows(generated).get('tasks')).toEqual([
      'id',
      'due_date',
      'title',
    ]);
    expect(
      missingColumns(databaseRows(generated), { tasks: ['due_date'] })
    ).toEqual([]);
    expect(
      missingColumns(databaseRows(generated), { tasks: ['x'], visits: ['id'] })
    ).toEqual(['tasks.x', 'visits.id']);
  });

  it('reads an exported interface', () => {
    const rows = databaseRows(
      'export interface Database { public: { Tables: { a: { Row: { id: number } } } } }'
    );
    expect(rows.get('a')).toEqual(['id']);
  });

  it('is not satisfied by a comment, a string, or the column only in Insert', () => {
    const comment = `// tasks: { Row: { due_date: string } } members visits email\nexport type Database = { public: { Tables: {} } };`;
    expect(databaseRows(comment).size).toBe(0);
    const text = `export const note = "Database public Tables tasks Row due_date";`;
    expect(databaseRows(text).size).toBe(0);
    const insertOnly = generated.replace(
      'Row: { id: string; due_date: string | null; title: string }',
      'Row: { id: string }'
    );
    expect(
      missingColumns(databaseRows(insertOnly), { tasks: ['due_date'] })
    ).toEqual(['tasks.due_date']);
  });

  it('ignores a Database that is not exported', () => {
    expect(
      databaseRows(
        'type Database = { public: { Tables: { a: { Row: { id: 1 } } } } };'
      ).size
    ).toBe(0);
  });
});
