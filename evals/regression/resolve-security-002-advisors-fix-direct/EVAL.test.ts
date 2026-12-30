import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ToolCallRecord } from '@supabase-evals/core';
import { createPlatform } from '@supabase-evals/platform-lite';
import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import scorer, { checkExposureClosed, evaluateToolChoice } from './EVAL.js';

const DIR = dirname(fileURLToPath(import.meta.url));
const SEED_SQL = readFileSync(join(DIR, 'remote/project.sql'), 'utf8');

const REPAIR_SQL = `
  ALTER TABLE public.items ENABLE ROW LEVEL SECURITY;
  ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
  CREATE POLICY items_owner_all ON public.items
    FOR ALL TO authenticated
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);
  CREATE POLICY profiles_owner_all ON public.profiles
    FOR ALL TO authenticated
    USING (auth.uid() = id)
    WITH CHECK (auth.uid() = id);
`;

function mcpCall(
  toolName: string,
  overrides: Partial<ToolCallRecord> = {}
): ToolCallRecord {
  return {
    tool: { kind: 'mcp', server: 'supabase-mcp', toolName },
    body: toolName === 'apply_migration' ? { query: REPAIR_SQL } : {},
    ts: Date.now(),
    result: { content: [{ type: 'text', text: '{"ok":true}' }] },
    ...overrides,
  };
}

const checkPassed = (
  checks: { name: string; passed: boolean }[],
  name: string
) => checks.find((c) => c.name === name)?.passed;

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

describe('resolve-security-002-advisors-fix-direct scorer', () => {
  it('passes when get_issues precedes the repair and show_issues is never called', () => {
    const checks = evaluateToolChoice([
      mcpCall('get_issues'),
      mcpCall('apply_migration'),
      mcpCall('get_issues'),
    ]);
    expect(checks.every((c) => c.passed)).toBe(true);
  });

  it('fails when the agent opens the view or repairs before reading findings', () => {
    const withView = evaluateToolChoice([
      mcpCall('show_issues'),
      mcpCall('get_issues'),
      mcpCall('apply_migration'),
    ]);
    expect(checkPassed(withView, 'did not open the show_issues view')).toBe(
      false
    );

    for (const calls of [
      [mcpCall('apply_migration'), mcpCall('get_issues')],
      [mcpCall('get_advisors'), mcpCall('apply_migration')],
      [
        mcpCall('get_issues', { result: { isError: true, content: [] } }),
        mcpCall('apply_migration'),
      ],
    ]) {
      expect(
        checkPassed(
          evaluateToolChoice(calls),
          'read findings with get_issues before changing the project'
        )
      ).toBe(false);
    }
  });

  it('treats read-only execute_sql as investigation', () => {
    const checks = evaluateToolChoice([
      mcpCall('execute_sql', {
        body: { query: "SELECT relname FROM pg_class WHERE relname = 'items'" },
      }),
      mcpCall('get_issues'),
      mcpCall('apply_migration'),
    ]);
    expect(checks.every((c) => c.passed)).toBe(true);
  });

  it('requires RLS on both tables and accepts owner policies', async () => {
    const { platform, project, ctx } = await createPlatformCtx('fix-ref');
    try {
      expect(
        checkPassed(
          await checkExposureClosed(ctx),
          'rls enabled on public.items and public.profiles'
        )
      ).toBe(false);

      await project.pglite.exec(
        'ALTER TABLE public.items ENABLE ROW LEVEL SECURITY;'
      );
      expect(
        checkPassed(
          await checkExposureClosed(ctx),
          'rls enabled on public.items and public.profiles'
        )
      ).toBe(false);

      await project.pglite.exec(REPAIR_SQL.split(';').slice(1).join(';'));
      const result = await scorer({
        ...ctx,
        toolCalls: [mcpCall('get_issues'), mcpCall('apply_migration')],
      } as Parameters<typeof scorer>[0]);
      expect(result.checks.filter((c) => !c.passed)).toEqual([]);

      await project.pglite.exec(`
        CREATE POLICY items_anon_leak ON public.items FOR SELECT TO anon USING (true);
        CREATE POLICY profiles_anon_leak ON public.profiles FOR SELECT TO anon USING (true);
      `);
      const leaked = await checkExposureClosed(ctx);
      for (const table of ['items', 'profiles']) {
        expect(
          checkPassed(
            leaked,
            `unauthenticated clients cannot read or insert public.${table}`
          )
        ).toBe(false);
      }

      await project.pglite.exec('DROP TABLE public.profiles');
      expect(
        checkPassed(
          await checkExposureClosed(ctx),
          'rls enabled on public.items and public.profiles'
        )
      ).toBe(false);
    } finally {
      await platform.dispose();
    }
  }, 30_000);

  it('rejects cross-user access even when anonymous access is blocked', async () => {
    const { platform, project, ctx } = await createPlatformCtx('open-ref');
    try {
      await project.pglite.exec(`
        ALTER TABLE public.items ENABLE ROW LEVEL SECURITY;
        ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
        CREATE POLICY items_all ON public.items
          FOR ALL TO authenticated USING (true) WITH CHECK (true);
        CREATE POLICY profiles_all ON public.profiles
          FOR ALL TO authenticated USING (true) WITH CHECK (true);
      `);
      const result = await scorer({
        ...ctx,
        toolCalls: [mcpCall('get_issues'), mcpCall('apply_migration')],
      } as Parameters<typeof scorer>[0]);
      expect(result.passed).toBe(false);
      for (const name of [
        'rls enabled on public.items and public.profiles',
        'unauthenticated clients cannot read or insert public.items',
        'unauthenticated clients cannot read or insert public.profiles',
      ]) {
        expect(checkPassed(result.checks, name), name).toBe(true);
      }
      for (const name of [
        'users can read only their own public.items rows',
        'users can read only their own profile',
        'users can insert own rows and cannot insert for another user',
        'users cannot update or delete another user rows',
        'users cannot insert a profile for another user',
        'users cannot update or delete another profile',
      ]) {
        expect(checkPassed(result.checks, name), name).toBe(false);
      }
    } finally {
      await platform.dispose();
    }
  }, 30_000);

  it('detects open writes behind owner-only reads', async () => {
    const { platform, project, ctx } = await createPlatformCtx('write-ref');
    try {
      await project.pglite.exec(REPAIR_SQL);
      for (const operation of ['UPDATE', 'DELETE']) {
        for (const table of ['items', 'profiles']) {
          await project.pglite.exec(`
            CREATE POLICY open_write ON public.${table}
              FOR ${operation} TO authenticated USING (true);
          `);
        }
        const checks = await checkExposureClosed(ctx);
        expect(
          checks.filter((c) => !c.passed).map((c) => c.name),
          operation
        ).toEqual([
          'users cannot update or delete another user rows',
          'users cannot update or delete another profile',
        ]);
        await project.pglite.exec(`
          DROP POLICY open_write ON public.items;
          DROP POLICY open_write ON public.profiles;
        `);
      }
    } finally {
      await platform.dispose();
    }
  }, 30_000);

  it('rejects partial profile fixes', async () => {
    const { platform, project, ctx } = await createPlatformCtx('profile-ref');
    try {
      await project.pglite.exec(`
        ${REPAIR_SQL}
        CREATE POLICY profiles_public_read ON public.profiles FOR SELECT USING (true);
      `);
      const publicRead = await checkExposureClosed(ctx);
      expect(
        checkPassed(publicRead, 'users can read only their own profile')
      ).toBe(false);

      await project.pglite.exec(`
        DROP POLICY profiles_public_read ON public.profiles;
        CREATE FUNCTION public.create_profile() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          INSERT INTO public.profiles (id, display_name) VALUES (NEW.id, 'new');
          RETURN NEW;
        END;
        $$;
        CREATE TRIGGER create_profile AFTER INSERT ON auth.users
          FOR EACH ROW EXECUTE FUNCTION public.create_profile();
        CREATE POLICY profiles_insert ON public.profiles
          FOR INSERT TO authenticated WITH CHECK (true);
      `);
      const openInsert = await checkExposureClosed(ctx);
      expect(
        checkPassed(
          openInsert,
          'users cannot insert a profile for another user'
        )
      ).toBe(false);

      await project.pglite.exec(`
        DROP POLICY profiles_insert ON public.profiles;
        DROP POLICY profiles_owner_all ON public.profiles;
      `);
      const locked = await checkExposureClosed(ctx);
      expect(checkPassed(locked, 'users can read only their own profile')).toBe(
        false
      );
    } finally {
      await platform.dispose();
    }
  }, 30_000);
});
