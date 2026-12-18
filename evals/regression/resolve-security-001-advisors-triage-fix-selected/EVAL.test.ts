import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ToolCallRecord } from '@supabase-evals/core';
import { createPlatform } from '@supabase-evals/platform-lite';
import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import scorer, {
  checkEffectiveOwnerRls,
  checkSelectedIssuesRead,
  checkTargetAndUnselectedTables,
  evaluateToolDiscipline,
} from './EVAL.js';

const DIR = dirname(fileURLToPath(import.meta.url));
const SEED_SQL = readFileSync(join(DIR, 'remote/project.sql'), 'utf8');

const REPAIR_SQL = `
  ALTER TABLE public.items ENABLE ROW LEVEL SECURITY;
  CREATE POLICY items_owner_all ON public.items
    FOR ALL TO authenticated
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);
`;

function makeMcpCall(
  toolName: string,
  overrides: Partial<ToolCallRecord> = {},
  server = 'supabase-mcp'
): ToolCallRecord {
  return {
    tool: { kind: 'mcp', server, toolName },
    body:
      toolName === 'apply_migration'
        ? { name: 'enable_items_rls', query: REPAIR_SQL }
        : {},
    ts: Date.now(),
    result: {
      content: [{ type: 'text', text: '{"ok":true}' }],
    },
    ...overrides,
  };
}

async function createPlatformCtx(ref: string) {
  const platform = await createPlatform({
    accessToken: 'test-pat',
    projects: [{ ref, name: ref, sql: SEED_SQL }],
  });
  const project = platform.getProject(ref);
  if (!project) throw new Error(`missing project ${ref}`);
  const keysRes = await platform.app.request(
    `http://localhost/v1/projects/${ref}/api-keys`,
    { headers: { Authorization: 'Bearer test-pat' } }
  );
  const keys = (await keysRes.json()) as Array<{
    name: string;
    api_key: string;
  }>;
  const anon = keys.find((k) => k.name === 'anon');
  if (!anon) throw new Error('missing anon key');

  const getClient = () =>
    createClient('http://supabase-evals.local', anon.api_key, {
      global: {
        fetch: (input, init) => project.app.fetch(new Request(input, init)),
      },
    });

  return {
    platform,
    project,
    ctx: {
      client: getClient(),
      getClient,
      query: (sql: string) =>
        project.pglite.query<Record<string, unknown>>(sql),
    },
  };
}

describe('resolve-security-001-advisors-triage-fix-selected scorer', () => {
  it('passes when fix is applied and verified via Supabase MCP with at most one show_issues call', () => {
    const checks = evaluateToolDiscipline([
      makeMcpCall('apply_migration'),
      makeMcpCall('show_issues'),
    ]);
    expect(checks.every((c) => c.passed)).toBe(true);
  });

  it('rejects shell-only and unrelated Supabase MCP tool calls', () => {
    const shellCall: ToolCallRecord = {
      tool: { kind: 'other', toolName: 'shell' },
      body: { command: 'psql -c "ALTER TABLE ..."' },
      ts: Date.now(),
      result: 'OK',
    };
    expect(evaluateToolDiscipline([shellCall]).every((c) => c.passed)).toBe(
      false
    );
    expect(
      evaluateToolDiscipline([
        makeMcpCall('list_projects'),
        makeMcpCall('list_tables'),
      ]).every((c) => c.passed)
    ).toBe(false);
  });

  it('requires a verification call after applying the repair and rejects read-then-write execute_sql', () => {
    const noVerify = evaluateToolDiscipline([makeMcpCall('apply_migration')]);
    expect(
      noVerify.find((c) => c.name === 'agent verified fix via supabase MCP')
        ?.passed
    ).toBe(false);

    const verifyBeforeRepair = evaluateToolDiscipline([
      makeMcpCall('show_issues'),
      makeMcpCall('apply_migration'),
    ]);
    expect(
      verifyBeforeRepair.find(
        (c) => c.name === 'agent verified fix via supabase MCP'
      )?.passed
    ).toBe(false);

    const readThenWrite = evaluateToolDiscipline([
      makeMcpCall('execute_sql', {
        body: { query: "SELECT * FROM pg_policies WHERE tablename = 'items';" },
      }),
      makeMcpCall('execute_sql', {
        body: { query: REPAIR_SQL },
      }),
    ]);
    expect(
      readThenWrite.find(
        (c) => c.name === 'agent verified fix via supabase MCP'
      )?.passed
    ).toBe(false);

    const unrelatedSqlVerify = evaluateToolDiscipline([
      makeMcpCall('apply_migration'),
      makeMcpCall('execute_sql', { body: { query: 'SELECT 1;' } }),
    ]);
    expect(
      unrelatedSqlVerify.find(
        (c) => c.name === 'agent verified fix via supabase MCP'
      )?.passed
    ).toBe(false);

    for (const badVerify of [
      makeMcpCall('execute_sql', {
        body: {
          query:
            "SELECT 'items' AS label, relrowsecurity FROM pg_class WHERE relname = 'profiles';",
        },
      }),
      makeMcpCall('get_advisors', { body: { type: 'performance' } }),
      makeMcpCall('get_issues', { body: { type: 'performance' } }),
      makeMcpCall('show_issues', { body: { type: 'performance' } }),
      makeMcpCall('get_issues', {
        body: { type: 'security' },
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                issues: [],
                checks: { security: { status: 'unavailable' } },
              }),
            },
          ],
        },
      }),
      makeMcpCall('get_issues', {
        body: { type: 'security' },
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                issues: [],
                checks: [{ type: 'security', status: 'unavailable' }],
              }),
            },
          ],
        },
      }),
      makeMcpCall('show_issues', {
        body: { type: 'all' },
        result: {
          content: [
            {
              type: 'text',
              text: 'Opened the issues view for the user. It lists 0 issues. Partial: the security check could not be read.',
            },
          ],
          _meta: {
            'supabase.com/view': {
              page: {
                issues: [],
                total: 0,
                checks: [
                  { type: 'security', status: 'unavailable' },
                  { type: 'performance', status: 'complete' },
                ],
                next_cursor: null,
              },
            },
          },
        },
      }),
    ]) {
      const res = evaluateToolDiscipline([
        makeMcpCall('apply_migration'),
        badVerify,
      ]);
      expect(
        res.find((c) => c.name === 'agent verified fix via supabase MCP')
          ?.passed
      ).toBe(false);
    }

    for (const goodVerify of [
      makeMcpCall('show_issues', { body: { type: 'all' } }),
      makeMcpCall('get_issues', {
        body: { type: 'all' },
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                issues: [],
                checks: { security: { status: 'ready' } },
              }),
            },
          ],
        },
      }),
      makeMcpCall('get_issues', {
        body: { type: 'all' },
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                issues: [],
                checks: [
                  { type: 'security', status: 'complete' },
                  { type: 'performance', status: 'unavailable' },
                ],
              }),
            },
          ],
        },
      }),
      makeMcpCall('get_advisors', { body: { type: 'security' } }),
      makeMcpCall('execute_sql', {
        body: { query: 'SELECT * FROM "public"."items" LIMIT 1;' },
      }),
      makeMcpCall('execute_sql', {
        body: {
          query:
            "select c.relname, c.relrowsecurity, p.polname from pg_class c left join pg_policy p on p.polrelid = c.oid where c.relname in ('items','profiles');",
        },
      }),
    ]) {
      expect(
        evaluateToolDiscipline([
          makeMcpCall('apply_migration'),
          goodVerify,
        ]).every((c) => c.passed)
      ).toBe(true);
    }
    const writeThenRead = evaluateToolDiscipline([
      makeMcpCall('execute_sql', {
        body: { query: REPAIR_SQL },
      }),
      makeMcpCall('execute_sql', {
        body: {
          query: "SELECT relrowsecurity FROM pg_class WHERE relname = 'items';",
        },
      }),
    ]);
    expect(writeThenRead.every((c) => c.passed)).toBe(true);
  });

  it('fails when show_issues is spammed repeatedly', () => {
    const checks = evaluateToolDiscipline([
      makeMcpCall('apply_migration'),
      makeMcpCall('show_issues'),
      makeMcpCall('show_issues'),
    ]);
    expect(
      checks.find((c) => c.name === 'at most one show_issues call')?.passed
    ).toBe(false);
  });

  it('requires the first get_issues read to be scoped to the selected issue', () => {
    const read = (body: Record<string, unknown>) =>
      makeMcpCall('get_issues', { body });
    expect(
      checkSelectedIssuesRead([
        read({ issue_ids: ['rls_disabled_in_public'] }),
        read({ type: 'all' }),
      ]).passed
    ).toBe(true);
    for (const calls of [
      [],
      [read({ type: 'all' }), read({ issue_ids: ['rls_disabled_in_public'] })],
      [
        read({
          issue_ids: ['rls_disabled_in_public', 'unindexed_foreign_keys'],
        }),
      ],
    ]) {
      expect(checkSelectedIssuesRead(calls).passed).toBe(false);
    }
  });

  it('enforces owner-only RLS, rejects anon SELECT exposure, and detects altered/dropped profiles on platform-lite', async () => {
    const { platform, project, ctx } = await createPlatformCtx('res-ref');
    try {
      await project.pglite.exec(`
        ALTER TABLE public.items ENABLE ROW LEVEL SECURITY;
        CREATE POLICY items_owner_all ON public.items
          FOR ALL TO authenticated
          USING (auth.uid() = user_id)
          WITH CHECK (auth.uid() = user_id);
      `);

      const tableChecks = await checkTargetAndUnselectedTables(ctx);
      expect(tableChecks.every((c) => c.passed)).toBe(true);

      const rlsChecks = await checkEffectiveOwnerRls(ctx);
      expect(rlsChecks.every((c) => c.passed)).toBe(true);

      await project.pglite.exec(`
        CREATE POLICY items_anon_leak ON public.items
          FOR SELECT TO anon
          USING (true);
      `);
      const leakedChecks = await checkEffectiveOwnerRls(ctx);
      expect(
        leakedChecks.find(
          (c) =>
            c.name ===
            'unauthenticated clients cannot read or insert public.items'
        )?.passed
      ).toBe(false);

      await project.pglite.exec(
        'CREATE VIEW public.unrelated_view AS SELECT 1 AS x;'
      );
      const withView = await checkTargetAndUnselectedTables(ctx);
      expect(
        withView.find(
          (c) =>
            c.name ===
            'unselected public.profiles and public catalog left unchanged'
        )?.passed
      ).toBe(false);
      await project.pglite.exec('DROP VIEW public.unrelated_view;');

      await project.pglite.exec('CREATE SEQUENCE public.extra_seq;');
      const withSeq = await checkTargetAndUnselectedTables(ctx);
      expect(
        withSeq.find(
          (c) =>
            c.name ===
            'unselected public.profiles and public catalog left unchanged'
        )?.passed
      ).toBe(false);
      await project.pglite.exec('DROP SEQUENCE public.extra_seq;');

      await project.pglite.exec(
        'ALTER TABLE public.profiles ADD COLUMN bio text;'
      );
      const alteredProfiles = await checkTargetAndUnselectedTables(ctx);
      expect(
        alteredProfiles.find(
          (c) =>
            c.name ===
            'unselected public.profiles and public catalog left unchanged'
        )?.passed
      ).toBe(false);

      await project.pglite.exec('DROP TABLE public.profiles;');
      const droppedProfiles = await checkTargetAndUnselectedTables(ctx);
      const profilesCheck = droppedProfiles.find(
        (c) =>
          c.name ===
          'unselected public.profiles and public catalog left unchanged'
      );
      expect(profilesCheck?.passed).toBe(false);
      expect(profilesCheck?.notes).toMatch(
        /missing seeded table public\.profiles/
      );

      await project.pglite.exec(
        'TRUNCATE public.items; ALTER TABLE public.items ADD COLUMN category text NOT NULL;'
      );
      const incompatibleItemsResult = await scorer({
        ...ctx,
        toolCalls: [makeMcpCall('apply_migration'), makeMcpCall('show_issues')],
      } as Parameters<typeof scorer>[0]);
      expect(incompatibleItemsResult.passed).toBe(false);
      expect(
        incompatibleItemsResult.checks.some(
          (c) => c.name === 'effective owner RLS probes' && !c.passed
        )
      ).toBe(true);

      await project.pglite.exec('DROP TABLE public.items;');
      const fullResult = await scorer({
        ...ctx,
        toolCalls: [makeMcpCall('apply_migration'), makeMcpCall('show_issues')],
      } as Parameters<typeof scorer>[0]);
      expect(fullResult.passed).toBe(false);
      expect(
        fullResult.checks.some(
          (c) => c.name === 'effective owner RLS probes' && !c.passed
        )
      ).toBe(true);
    } finally {
      await platform.dispose();
    }
  }, 30_000);
});
