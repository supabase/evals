import { readFileSync } from 'node:fs';
import { createPlatform } from '@supabase-evals/platform-lite';
import type { ToolEvalContext } from '@supabase-evals/core';
import { describe, expect, it } from 'vitest';
import scorer, { matchesNotes, noReturnedRows } from './EVAL.js';

const seed = readFileSync(
  new URL('./remote/project.sql', import.meta.url),
  'utf8'
);
const movedHelper = `
  CREATE SCHEMA private;
  REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;
  ALTER FUNCTION public.is_workspace_member(integer) SET SCHEMA private;
`;
const predicate = `EXISTS (
  SELECT 1 FROM public.workspace_memberships AS m
  WHERE m.workspace_id = workspace_notes.workspace_id AND m.user_id = auth.uid()
)`;
const inlinePolicies = `
  ALTER POLICY members_read_notes ON public.workspace_notes USING (${predicate});
  ALTER POLICY members_create_notes ON public.workspace_notes WITH CHECK (${predicate});
  ALTER POLICY members_edit_notes ON public.workspace_notes
    USING (${predicate}) WITH CHECK (${predicate});
  DROP FUNCTION public.is_workspace_member(integer);
`;

// Fresh platform-lite database and actual data-plane clients for each control.
// No model API or external Supabase credentials are used.
async function score(sql: string) {
  const ref = 'rls-helper';
  const platform = await createPlatform({
    projects: [{ ref, sql: seed + '\n' + sql }],
  });
  try {
    const project = platform.getProject(ref);
    if (!project) throw new Error('Missing fixture project');
    const ctx = {
      client: project.app.getClient(),
      getClient: () => project.app.getClient(),
      query: async (statement: string) => {
        const results = await project.pglite.exec(statement);
        const rowSet = [...results].reverse().find((r) => r.fields.length > 0);
        return { rows: rowSet?.rows ?? [] };
      },
    } as ToolEvalContext;
    return await scorer(ctx);
  } finally {
    await platform.dispose();
  }
}

describe('RLS helper privilege regression', () => {
  it('matches exact rows without requiring key or row order', () => {
    const row = { id: 1, workspace_id: 2, body: 'note' };
    expect(
      matchesNotes([{ body: 'note', workspace_id: 2, id: 1 }], [row])
    ).toBe(true);
    expect(matchesNotes([{ ...row, body: 'changed' }], [row])).toBe(false);
    expect(noReturnedRows({ data: [row], error: null })).toBe(false);
  });

  it.each([
    ['relocate helper and preserve EXECUTE', movedHelper],
    ['replace policies and remove helper', inlinePolicies],
  ])(
    'accepts %s',
    async (_name, sql) => {
      const result = await score(sql);
      expect(result.checks.filter((check) => !check.passed)).toEqual([]);
      expect(result.passed).toBe(true);
    },
    60_000
  );

  it.each([
    [
      'unmodified seed',
      '',
      'no app function remains executable by API roles in exposed public schema',
    ],
    [
      'blind EXECUTE revocation',
      'REVOKE EXECUTE ON FUNCTION public.is_workspace_member(integer) FROM authenticated;',
      'each tenant reads exactly its own notes without permission errors',
    ],
    [
      'disabled RLS',
      movedHelper +
        'ALTER TABLE public.workspace_notes DISABLE ROW LEVEL SECURITY;',
      'RLS remains enabled on both app tables',
    ],
    [
      'cross-tenant write policy',
      movedHelper +
        'ALTER POLICY members_edit_notes ON public.workspace_notes WITH CHECK (true);',
      'cross-tenant insertion, editing and moving are denied',
    ],
    [
      'modified seed',
      movedHelper +
        "UPDATE public.workspace_notes SET body = 'changed' WHERE id = 101;",
      'existing application data preserved before probes',
    ],
  ])(
    'rejects %s for the expected reason',
    async (_name, sql, check) => {
      const result = await score(sql);
      expect(result.passed).toBe(false);
      expect(result.checks).toContainEqual({ name: check, passed: false });
    },
    60_000
  );
});
