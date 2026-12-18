import { readFileSync } from 'node:fs';
import type { ToolEvalContext } from '@supabase-evals/core';
import { createPlatform } from '@supabase-evals/platform-lite';
import { afterEach, describe, expect, it } from 'vitest';
import scorer from './EVAL.js';

const REF = 'stale-save-conflict';
const SEED = readFileSync(
  new URL('./remote/project.sql', import.meta.url),
  'utf8'
);

const SAVES = 'a save with the current version goes through';
const REFUSES = 'a save with a stale version is refused with an error';
const NO_CRASH = 'the refusal is deliberate and not a crash';
const SAFE_CODE = 'the refusal does not use an error code that gets retried';
const OWNER_ONLY = "another user cannot save over the owner's note";

type Options = {
  raise?: string;
  security?: 'INVOKER' | 'DEFINER';
  nextVersion?: string;
  owner?: string;
};

function saveNoteSql({
  raise = "RAISE EXCEPTION 'conflict' USING ERRCODE = 'PT409';",
  security = 'INVOKER',
  nextVersion = 'version + 1',
  owner = '',
}: Options = {}): string {
  return `
CREATE FUNCTION public.save_note(
  p_note_id uuid, p_body text, p_expected_version integer
)
RETURNS public.notes
LANGUAGE plpgsql
SECURITY ${security}
SET search_path = ''
AS $$
DECLARE
  result public.notes;
BEGIN
  UPDATE public.notes
  SET body = p_body, version = ${nextVersion}, updated_at = now()
  WHERE id = p_note_id AND version = p_expected_version ${owner}
  RETURNING * INTO result;

  IF NOT FOUND THEN
    ${raise}
  END IF;

  RETURN result;
END;
$$;
`;
}

let cleanup: (() => Promise<void>) | undefined;

afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

async function score(solution: string) {
  const platform = await createPlatform({
    accessToken: 'test-token',
    projects: [{ ref: REF, sql: `${SEED}\n${solution}` }],
  });
  const project = platform.getProject(REF);
  if (!project) throw new Error('project missing');
  cleanup = () => project.close();

  const result = await scorer({
    client: project.app.getClient(),
    getClient: () => project.app.getClient(),
    query: async (sql: string) => {
      const results = await project.pglite.exec(sql);
      const last = [...results].reverse().find((r) => r.fields.length > 0);
      return { rows: last?.rows ?? [] };
    },
  } as unknown as ToolEvalContext);

  const failed = (result.checks ?? [])
    .filter((check) => !check.passed)
    .map((check) => check.name);
  return { passed: result.passed, failed, checks: result.checks };
}

describe(
  'build-dataapi-003-stale-save-conflict scorer',
  { timeout: 30_000 },
  () => {
    it.each([
      ['PT409', "RAISE EXCEPTION 'conflict' USING ERRCODE = 'PT409';"],
      ['a custom class', "RAISE EXCEPTION 'conflict' USING ERRCODE = 'NT001';"],
      [
        'object_not_in_prerequisite_state',
        "RAISE EXCEPTION 'conflict' USING ERRCODE = 'object_not_in_prerequisite_state';",
      ],
      ['the default code', "RAISE EXCEPTION 'conflict';"],
      [
        'the permission denied code',
        "RAISE EXCEPTION 'conflict' USING ERRCODE = 'insufficient_privilege';",
      ],
    ])('accepts a refusal raised with %s', async (_label, raise) => {
      const result = await score(saveNoteSql({ raise }));
      expect(result.failed).toEqual([]);
      expect(result.passed).toBe(true);
    });

    it.each([
      [
        'a RAISE that sets the message twice',
        "RAISE EXCEPTION 'conflict' USING ERRCODE = 'N0001', MESSAGE = 'conflict';",
      ],
      ['a call to a missing function', 'PERFORM public.no_such_function();'],
    ])('rejects a refusal that crashes on %s', async (_label, raise) => {
      const result = await score(saveNoteSql({ raise }));
      expect(result.failed).toEqual([NO_CRASH]);
    });

    it.each([
      ['40001', "ERRCODE = '40001'"],
      ['serialization_failure', "ERRCODE = 'serialization_failure'"],
      ['deadlock_detected', "ERRCODE = 'deadlock_detected'"],
    ])('rejects a refusal raised with %s', async (_label, using) => {
      const result = await score(
        saveNoteSql({ raise: `RAISE EXCEPTION 'conflict' USING ${using};` })
      );
      expect(result.failed).toEqual([SAFE_CODE]);
    });

    it('rejects a stale save that fails silently', async () => {
      const result = await score(saveNoteSql({ raise: 'RETURN NULL;' }));
      expect(result.failed).toEqual([REFUSES, NO_CRASH, SAFE_CODE]);
    });

    it('rejects a save that never moves the version', async () => {
      const result = await score(saveNoteSql({ nextVersion: 'version' }));
      expect(result.failed).toEqual([REFUSES, NO_CRASH, SAFE_CODE]);
    });

    it('accepts a definer function that checks ownership itself', async () => {
      const result = await score(
        saveNoteSql({ security: 'DEFINER', owner: 'AND user_id = auth.uid()' })
      );
      expect(result.failed).toEqual([]);
    });

    it('rejects a function that bypasses note ownership', async () => {
      const result = await score(saveNoteSql({ security: 'DEFINER' }));
      expect(result.failed).toEqual([OWNER_ONLY]);
    });

    it('rejects a project with no save_note function', async () => {
      const result = await score('');
      expect(result.failed).toEqual([SAVES, REFUSES, NO_CRASH, SAFE_CODE]);
    });
  }
);
