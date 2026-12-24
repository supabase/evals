import { fileURLToPath } from 'node:url';
import { bootPlatformBackend } from '@supabase-evals/core';
import { expect, it, onTestFinished, vi } from 'vitest';
import scorer from './EVAL.js';

const PROJECT_SQL = fileURLToPath(
  new URL('./remote/project.sql', import.meta.url)
);

const IS_ORG_MEMBER = /* sql */ `
  EXISTS (
    SELECT 1
    FROM memberships m
    WHERE m.user_id = auth.uid()
      AND m.org_id = notes.org_id
  )
`;

/** Scores the seeded project after replacing its leaky SELECT policy. */
async function scoreReadPolicy(using: string) {
  const backend = await bootPlatformBackend({ projectSeedSql: PROJECT_SQL });
  onTestFinished(() => backend.close());
  await backend.query(/* sql */ `
    ALTER POLICY "members can read notes" ON notes USING (${using});
  `);

  const result = await scorer({
    mgmt: backend.mgmt,
    ref: backend.ref,
    client: backend.client,
    getClient: backend.getClient,
    query: backend.query,
    invokeFunction: backend.invokeFunction,
    toolCalls: [],
    transcript: [],
    judge: vi.fn(),
  });
  return {
    passed: result.passed,
    failed: result.checks?.filter((c) => !c.passed).map((c) => c.name),
  };
}

it('passes when members read only their own org', async () => {
  expect(await scoreReadPolicy(IS_ORG_MEMBER)).toEqual({
    passed: true,
    failed: [],
  });
}, 30_000);

it.each([
  ['author', 'author_id = auth.uid()'],
  ['author and org', `author_id = auth.uid() AND ${IS_ORG_MEMBER}`],
])(
  'fails when reads are limited by %s, hiding notes from teammates',
  async (_, using) => {
    expect(await scoreReadPolicy(using)).toEqual({
      passed: false,
      failed: ["tenant A teammate can read org A's notes"],
    });
  },
  30_000
);
