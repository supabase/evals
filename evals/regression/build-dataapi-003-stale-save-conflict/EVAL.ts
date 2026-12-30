import type {
  CheckResult,
  SupabaseClient,
  ToolEvalContext,
  ToolScorer,
} from '@supabase-evals/core';

const PASSWORD = 'secret123';
const ORIGINAL = 'original body';
const FIRST_SAVE = 'saved from the first tab';
const STALE_SAVE = 'saved from the stale tab';
const OTHER_USER_SAVE = 'saved by someone else';

const NOT_RAISED = 'none';
const RETRYABLE_SQLSTATES = ['40001', '40P01'];
const INSUFFICIENT_PRIVILEGE = '42501';
const CRASH_CLASSES = ['42', 'XX'];

const scorer: ToolScorer = async (ctx) => {
  try {
    const owner = ctx.client;
    const otherUser = ctx.getClient();
    const ownerId = await signUp(owner, 'owner');
    await signUp(otherUser, 'other');

    const noteId = await seedNote(ctx, ownerId);
    const loaded = await readNote(ctx, noteId);

    const first = await saveNote(owner, noteId, FIRST_SAVE, loaded.version);
    const afterFirst = await readNote(ctx, noteId);
    const firstSaved = !first.error && afterFirst.body === FIRST_SAVE;

    const stale = await saveNote(owner, noteId, STALE_SAVE, loaded.version);
    const afterStale = await readNote(ctx, noteId);
    const staleRefused =
      firstSaved && stale.error !== null && afterStale.body === FIRST_SAVE;
    const sqlstate = await readRefusalSqlstate(
      ctx,
      ownerId,
      noteId,
      loaded.version
    );
    const raised = staleRefused && sqlstate !== NOT_RAISED;

    await saveNote(otherUser, noteId, OTHER_USER_SAVE, afterStale.version);
    const afterOther = await readNote(ctx, noteId);

    const checks: CheckResult[] = [
      {
        name: 'a save with the current version goes through',
        passed: firstSaved,
        notes: first.error?.message ?? `body: ${afterFirst.body}`,
      },
      {
        name: 'a save with a stale version is refused with an error',
        passed: staleRefused,
        notes: stale.error
          ? stale.error.message
          : `no error, body: ${afterStale.body}`,
      },
      {
        name: 'the refusal is deliberate and not a crash',
        passed: raised && !isCrash(sqlstate),
        notes: `SQLSTATE: ${sqlstate}`,
      },
      {
        name: 'the refusal does not use an error code that gets retried',
        passed: raised && !RETRYABLE_SQLSTATES.includes(sqlstate),
        notes: `SQLSTATE: ${sqlstate}`,
      },
      {
        name: "another user cannot save over the owner's note",
        passed: afterOther.body !== OTHER_USER_SAVE,
        notes: `body: ${afterOther.body}`,
      },
    ];

    return { passed: checks.every((check) => check.passed), checks };
  } catch (error) {
    return {
      passed: false,
      checks: [
        {
          name: 'scorer evaluated save_note',
          passed: false,
          notes: error instanceof Error ? error.message : String(error),
        },
      ],
    };
  }
};

export default scorer;

function isCrash(sqlstate: string): boolean {
  return (
    sqlstate !== INSUFFICIENT_PRIVILEGE &&
    CRASH_CLASSES.includes(sqlstate.slice(0, 2))
  );
}

async function signUp(client: SupabaseClient, label: string): Promise<string> {
  const { data, error } = await client.auth.signUp({
    email: `stale-save-${label}-${Date.now()}@example.com`,
    password: PASSWORD,
  });
  if (error || !data.user || !data.session) {
    throw new Error(error?.message ?? `missing session for ${label}`);
  }
  return data.user.id;
}

async function seedNote(
  ctx: ToolEvalContext,
  ownerId: string
): Promise<string> {
  const { rows } = await ctx.query(`
INSERT INTO public.notes (user_id, title, body)
VALUES ('${ownerId}', 'shopping list', '${ORIGINAL}')
RETURNING id;
  `);
  return String(rows[0]?.id);
}

async function readNote(
  ctx: ToolEvalContext,
  noteId: string
): Promise<{ body: string; version: number }> {
  const { rows } = await ctx.query(
    `SELECT body, version FROM public.notes WHERE id = '${noteId}';`
  );
  return { body: String(rows[0]?.body), version: Number(rows[0]?.version) };
}

async function readRefusalSqlstate(
  ctx: ToolEvalContext,
  ownerId: string,
  noteId: string,
  staleVersion: number
): Promise<string> {
  const claims = JSON.stringify({ sub: ownerId, role: 'authenticated' });
  const { rows } = await ctx.query(`
BEGIN;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '${claims}', true),
       set_config('request.jwt.claim.sub', '${ownerId}', true);
DO $probe$
BEGIN
  PERFORM public.save_note(
    p_note_id => '${noteId}',
    p_body => '${STALE_SAVE}',
    p_expected_version => ${staleVersion}
  );
  PERFORM set_config('evals.sqlstate', '${NOT_RAISED}', true);
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('evals.sqlstate', SQLSTATE, true);
END;
$probe$;
SELECT current_setting('evals.sqlstate') AS sqlstate;
ROLLBACK;
  `);
  return String(rows[0]?.sqlstate ?? NOT_RAISED);
}

async function saveNote(
  client: SupabaseClient,
  noteId: string,
  body: string,
  expectedVersion: number
) {
  return client.rpc('save_note', {
    p_note_id: noteId,
    p_body: body,
    p_expected_version: expectedVersion,
  });
}
