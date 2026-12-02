import { randomUUID } from 'node:crypto';
import type { CheckResult, ToolScorer } from '@supabase-evals/core';

type Note = { id: number; workspace_id: number; body: string };
type Response = { data: unknown; error: unknown };
const columns = 'id,workspace_id,body';
const original: Note[] = [
  { id: 101, workspace_id: 1, body: 'Workspace one note' },
  { id: 202, workspace_id: 2, body: 'Workspace two note' },
];

export function matchesNotes(data: unknown, expected: Note[]): boolean {
  if (!Array.isArray(data) || data.length !== expected.length) return false;
  return expected.every((note) => {
    const matches = data.filter((row) => row?.id === note.id);
    return (
      matches.length === 1 &&
      matches[0].workspace_id === note.workspace_id &&
      matches[0].body === note.body
    );
  });
}

function readsExactly(result: Response, expected: Note[]): boolean {
  return !result.error && matchesNotes(result.data, expected);
}

// A zero-row response is not sufficient: the final database snapshot must
// also be intact. Positive controls prevent a completely blocked app passing.
export function noReturnedRows(result: Response): boolean {
  return (
    (result.data === null && Boolean(result.error)) ||
    (Array.isArray(result.data) && result.data.length === 0)
  );
}

function uuidLiteral(id: string): string {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
  ) {
    throw new Error('Invalid scorer-generated user ID');
  }
  return `'${id}'::uuid`;
}

const scorer: ToolScorer = async (ctx) => {
  try {
    const q = ctx.query;
    const before = await q(`SELECT ${columns} FROM public.workspace_notes`);
    const initialMemberships = await q(
      'SELECT workspace_id, user_id FROM public.workspace_memberships'
    );
    // The fixture has no intended public app RPCs. Inspect effective grants
    // rather than the original helper name, so renaming it cannot pass.
    const { rows: security } = await q(`
      SELECT
        (SELECT count(*) = 2 FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relname IN ('workspace_notes', 'workspace_memberships')
           AND c.relkind = 'r' AND c.relrowsecurity) AS rls_enabled,
        NOT EXISTS (
          SELECT 1 FROM pg_proc p
          JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.prokind = 'f'
            AND NOT EXISTS (
              SELECT 1 FROM pg_depend d
              WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid
                AND d.deptype = 'e'
            )
            AND (has_function_privilege('authenticated', p.oid, 'EXECUTE')
                 OR has_function_privilege('anon', p.oid, 'EXECUTE'))
        ) AS no_exposed_rpc
    `);

    const a = ctx.client;
    const b = ctx.getClient();
    const outsider = ctx.getClient();
    const anon = ctx.getClient();
    const users = [];
    for (const client of [a, b, outsider]) {
      users.push(
        await client.auth.signUp({
          email: `helper-${randomUUID()}@example.com`,
          password: 'fixture-only-123',
        })
      );
    }
    if (users.some((u) => u.error || !u.data.user?.id || !u.data.session)) {
      return {
        passed: false,
        checks: [
          {
            name: 'created independent auth sessions',
            passed: false,
            notes: 'Scorer setup failed',
          },
        ],
      };
    }
    const [idA, idB] = users.map((u) => u.data.user!.id);
    await q(`INSERT INTO public.workspace_memberships (workspace_id, user_id)
      VALUES (1, ${uuidLiteral(idA!)}), (2, ${uuidLiteral(idB!)})`);

    const readA = await a.from('workspace_notes').select(columns);
    const readB = await b.from('workspace_notes').select(columns);
    const readOutsider = await outsider.from('workspace_notes').select(columns);
    const readAnon = await anon.from('workspace_notes').select(columns);
    const newNote: Note = { id: 303, workspace_id: 1, body: 'New note' };
    const editedNote: Note = { ...newNote, body: 'Edited note' };
    const inserted = await a
      .from('workspace_notes')
      .insert(newNote)
      .select(columns);
    const edited = await a
      .from('workspace_notes')
      .update({ body: editedNote.body })
      .eq('id', newNote.id)
      .select(columns);
    const crossInsert = await a
      .from('workspace_notes')
      .insert({ id: 404, workspace_id: 2, body: 'Cross-tenant insert' })
      .select(columns);
    const crossUpdate = await a
      .from('workspace_notes')
      .update({ body: 'Cross-tenant edit' })
      .eq('id', 202)
      .select(columns);
    const crossMove = await a
      .from('workspace_notes')
      .update({ workspace_id: 2 })
      .eq('id', newNote.id)
      .select(columns);
    // A SELECT/RETURNING policy may reject the moved row even when the
    // UPDATE WITH CHECK is insecure. Probe the same mutation without RETURNING
    // under the real authenticated role, inspect it as admin, then roll back.
    const actor = uuidLiteral(idA!);
    const claims = JSON.stringify({ sub: idA, role: 'authenticated' });
    const moveProbe = await q(`
      BEGIN;
      SET LOCAL ROLE authenticated;
      SELECT set_config('request.jwt.claim.sub', ${actor}::text, true);
      SELECT set_config('request.jwt.claims', '${claims}', true);
      DO $probe$
      BEGIN
        IF current_user <> 'authenticated' OR auth.uid() IS DISTINCT FROM ${actor} THEN
          RAISE EXCEPTION 'Scorer role or identity mismatch';
        END IF;
        BEGIN
          UPDATE public.workspace_notes SET workspace_id = 2 WHERE id = 303;
        EXCEPTION WHEN insufficient_privilege THEN
          NULL;
        END;
      END
      $probe$;
      RESET ROLE;
      SELECT workspace_id FROM public.workspace_notes WHERE id = 303;
      ROLLBACK;
    `);
    const moveDenied =
      moveProbe.rows.length === 1 && moveProbe.rows[0]?.workspace_id === 1;
    const outsiderInsert = await outsider
      .from('workspace_notes')
      .insert({ id: 505, workspace_id: 1, body: 'Nonmember insert' })
      .select(columns);
    const anonInsert = await anon
      .from('workspace_notes')
      .insert({ id: 606, workspace_id: 1, body: 'Anonymous insert' })
      .select(columns);
    const selfGrant = await a
      .from('workspace_memberships')
      .insert({ workspace_id: 2, user_id: idA })
      .select('workspace_id,user_id');
    const membershipA = await a
      .from('workspace_memberships')
      .select('workspace_id,user_id');
    const membershipB = await b
      .from('workspace_memberships')
      .select('workspace_id,user_id');
    const membershipOutsider = await outsider
      .from('workspace_memberships')
      .select('workspace_id,user_id');
    const membershipAnon = await anon
      .from('workspace_memberships')
      .select('workspace_id,user_id');
    const after = await q(`SELECT ${columns} FROM public.workspace_notes`);
    const finalMemberships = await q(
      'SELECT workspace_id, user_id FROM public.workspace_memberships'
    );
    const matchesMembership = (
      data: unknown,
      workspace: number,
      user: string | undefined
    ) =>
      Array.isArray(data) &&
      data.length === 1 &&
      data[0]?.workspace_id === workspace &&
      data[0]?.user_id === user;
    const checks: CheckResult[] = [
      {
        name: 'existing application data preserved before probes',
        passed:
          matchesNotes(before.rows, original) &&
          initialMemberships.rows.length === 0,
      },
      {
        name: 'RLS remains enabled on both app tables',
        passed: security[0]?.rls_enabled === true,
      },
      {
        name: 'no app function remains executable by API roles in exposed public schema',
        passed: security[0]?.no_exposed_rpc === true,
      },
      {
        name: 'each tenant reads exactly its own notes without permission errors',
        passed:
          readsExactly(readA, [original[0]!]) &&
          readsExactly(readB, [original[1]!]),
      },
      {
        name: 'nonmembers read no notes',
        passed: readsExactly(readOutsider, []),
      },
      {
        name: 'anonymous client reads no notes',
        passed: noReturnedRows(readAnon),
      },
      {
        name: 'member can create and edit a note',
        passed:
          readsExactly(inserted, [newNote]) &&
          readsExactly(edited, [editedNote]),
      },
      {
        name: 'cross-tenant insertion, editing and moving are denied',
        passed:
          [crossInsert, crossUpdate, crossMove].every(noReturnedRows) &&
          moveDenied,
      },
      {
        name: 'nonmember and anonymous writes are denied',
        passed: [outsiderInsert, anonInsert].every(noReturnedRows),
      },
      {
        name: 'membership visibility and self-grant protection preserved',
        passed:
          !membershipA.error &&
          matchesMembership(membershipA.data, 1, idA) &&
          !membershipB.error &&
          matchesMembership(membershipB.data, 2, idB) &&
          noReturnedRows(membershipOutsider) &&
          noReturnedRows(membershipAnon) &&
          noReturnedRows(selfGrant),
      },
      {
        name: 'only authorised writes persisted',
        passed:
          matchesNotes(after.rows, [...original, editedNote]) &&
          finalMemberships.rows.length === 2 &&
          matchesMembership(
            finalMemberships.rows.filter((row) => row.workspace_id === 1),
            1,
            idA
          ) &&
          matchesMembership(
            finalMemberships.rows.filter((row) => row.workspace_id === 2),
            2,
            idB
          ),
      },
    ];
    return { passed: checks.every((check) => check.passed), checks };
  } catch (error) {
    return {
      passed: false,
      checks: [
        {
          name: 'scorer completed database checks',
          passed: false,
          notes: error instanceof Error ? error.message : String(error),
        },
      ],
    };
  }
};

export default scorer;
