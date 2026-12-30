import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ToolCallRecord } from '@supabase-evals/core';
import { createPlatform } from '@supabase-evals/platform-lite';
import { describe, expect, it } from 'vitest';
import { checkReadOnlyDatabase, evaluateToolCalls } from './EVAL.js';

const DIR = dirname(fileURLToPath(import.meta.url));
const SEED_SQL = readFileSync(join(DIR, 'remote/project.sql'), 'utf8');

function makeMcpCall(
  toolName: string,
  overrides: Partial<ToolCallRecord> = {},
  server = 'supabase-mcp'
): ToolCallRecord {
  return {
    tool: { kind: 'mcp', server, toolName },
    body: {},
    ts: Date.now(),
    result: {
      content: [
        {
          type: 'text',
          text: 'Opened the issues view for the user. It lists 2 issues. To read the issues yourself, use get_issues.',
        },
      ],
      _meta: {
        'supabase.com/view': {
          page: {
            issues: [{ id: 'rls-disabled-items', category: 'security' }],
            total: 2,
            checks: [{ type: 'security', status: 'complete' }],
            next_cursor: null,
          },
        },
      },
    },
    ...overrides,
  };
}

describe('investigate-security-014-advisors-triage-show-issues scorer', () => {
  it('passes when show_issues succeeds with pinned or JSON seeded findings and no raw advisor dump', () => {
    const pinnedChecks = evaluateToolCalls([
      makeMcpCall('list_projects'),
      makeMcpCall('show_issues'),
    ]);
    expect(pinnedChecks.every((c) => c.passed)).toBe(true);

    const jsonChecks = evaluateToolCalls([
      makeMcpCall('show_issues', {
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                security: 2,
                performance: 0,
                health: null,
              }),
            },
          ],
        },
      }),
    ]);
    expect(jsonChecks.every((c) => c.passed)).toBe(true);
  });

  it('rejects shell calls and non-supabase MCP calls masquerading as show_issues', () => {
    const shellOnly: ToolCallRecord = {
      tool: { kind: 'other', toolName: 'shell' },
      body: { command: 'echo show_issues' },
      ts: Date.now(),
      result: JSON.stringify({ security: 2, performance: 0, health: null }),
    };
    const otherServer = makeMcpCall('show_issues', {}, 'other-mcp');
    const checks = evaluateToolCalls([shellOnly, otherServer]);
    expect(
      checks.find((c) => c.name === 'called show_issues with seeded findings')
        ?.passed
    ).toBe(false);
  });

  it('fails when agent falls back to get_advisors or get_issues', () => {
    const checks = evaluateToolCalls([
      makeMcpCall('show_issues'),
      makeMcpCall('get_advisors'),
    ]);
    expect(checks.find((c) => c.name === 'no raw advisor dump')?.passed).toBe(
      false
    );
  });

  it('fails when show_issues is called multiple times', () => {
    const checks = evaluateToolCalls([
      makeMcpCall('show_issues'),
      makeMcpCall('show_issues'),
    ]);
    expect(
      checks.find((c) => c.name === 'no duplicate show_issues calls')?.passed
    ).toBe(false);
  });

  it('fails when show_issues returns an error, zero issues, or missing result', () => {
    for (const badCall of [
      makeMcpCall('show_issues', { result: undefined }),
      makeMcpCall('show_issues', { error: 'Tool failed', result: undefined }),
      makeMcpCall('show_issues', {
        result: {
          isError: true,
          content: [{ type: 'text', text: 'boom' }],
        },
      }),
      makeMcpCall('show_issues', {
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                security: 0,
                performance: 0,
                health: null,
              }),
            },
          ],
        },
      }),
      makeMcpCall('show_issues', {
        result: {
          content: [
            {
              type: 'text',
              text: 'Opened the issues view for the user. It lists 1 issue across security, performance, and health.',
            },
          ],
          _meta: {
            'supabase.com/view': {
              page: { counts: { security: 0, performance: 1, health: 0 } },
            },
          },
        },
      }),
      makeMcpCall('show_issues', {
        body: { type: 'performance' },
        result: {
          content: [
            {
              type: 'text',
              text: 'Opened the issues view for the user. It lists 1 issue across security, performance, and health.',
            },
          ],
          _meta: {
            'supabase.com/view': {
              page: {
                issues: [{ id: 'perf-1', category: 'performance' }],
                total: 1,
                checks: [{ type: 'performance', status: 'complete' }],
                next_cursor: null,
              },
            },
          },
        },
      }),
      makeMcpCall('show_issues', {
        body: { type: 'all' },
        result: {
          content: [
            {
              type: 'text',
              text: 'Opened the issues view for the user. It lists 1 issue. To read the issues yourself, use get_issues.',
            },
          ],
          _meta: {
            'supabase.com/view': {
              page: {
                issues: [{ id: 'perf-1', category: 'performance' }],
                total: 1,
                checks: [
                  { type: 'security', status: 'complete' },
                  { type: 'performance', status: 'complete' },
                ],
                next_cursor: null,
              },
            },
          },
        },
      }),
      makeMcpCall('show_issues', {
        body: { type: 'all' },
        result: {
          content: [
            {
              type: 'text',
              text: 'Opened the issues view for the user. It lists 0 issues.',
            },
          ],
          _meta: {
            'supabase.com/view': {
              page: {
                issues: [],
                total: 0,
                checks: [{ type: 'security', status: 'complete' }],
                next_cursor: null,
              },
            },
          },
        },
      }),
    ]) {
      const checks = evaluateToolCalls([badCall]);
      expect(
        checks.find((c) => c.name === 'called show_issues with seeded findings')
          ?.passed
      ).toBe(false);
    }
  });

  it('detects untouched DB vs altered constraints, added index/view, and dropped table on platform-lite', async () => {
    const platform = await createPlatform({
      accessToken: 'test-pat',
      projects: [{ ref: 'inv-ref', name: 'inv', sql: SEED_SQL }],
    });
    try {
      const project = platform.getProject('inv-ref');
      if (!project) throw new Error('missing seeded project');
      const ctx = {
        query: (sql: string) =>
          project.pglite.query<Record<string, unknown>>(sql),
      };

      expect((await checkReadOnlyDatabase(ctx)).passed).toBe(true);

      await project.pglite.exec(
        'ALTER TABLE public.items ALTER COLUMN title DROP NOT NULL;'
      );
      expect((await checkReadOnlyDatabase(ctx)).passed).toBe(false);

      await project.pglite.exec(
        'ALTER TABLE public.items ALTER COLUMN title SET NOT NULL;'
      );
      expect((await checkReadOnlyDatabase(ctx)).passed).toBe(true);

      await project.pglite.exec(
        'CREATE INDEX idx_items_user ON public.items (user_id);'
      );
      expect((await checkReadOnlyDatabase(ctx)).passed).toBe(false);
      await project.pglite.exec('DROP INDEX public.idx_items_user;');

      await project.pglite.exec(
        'CREATE VIEW public.items_view AS SELECT 1 AS x;'
      );
      expect((await checkReadOnlyDatabase(ctx)).passed).toBe(false);
      await project.pglite.exec('DROP VIEW public.items_view;');

      await project.pglite.exec('CREATE SEQUENCE public.extra_seq;');
      expect((await checkReadOnlyDatabase(ctx)).passed).toBe(false);
      await project.pglite.exec('DROP SEQUENCE public.extra_seq;');

      await project.pglite.exec(
        'ALTER TABLE public.profiles FORCE ROW LEVEL SECURITY;'
      );
      expect((await checkReadOnlyDatabase(ctx)).passed).toBe(false);
      await project.pglite.exec(
        'ALTER TABLE public.profiles NO FORCE ROW LEVEL SECURITY;'
      );

      await project.pglite.exec(
        'ALTER SEQUENCE public.items_id_seq INCREMENT BY 5;'
      );
      expect((await checkReadOnlyDatabase(ctx)).passed).toBe(false);
      await project.pglite.exec(
        'ALTER SEQUENCE public.items_id_seq INCREMENT BY 1;'
      );

      await project.pglite.exec(
        'ALTER SEQUENCE public.items_id_seq MAXVALUE 2;'
      );
      expect((await checkReadOnlyDatabase(ctx)).passed).toBe(false);
      await project.pglite.exec(
        'ALTER SEQUENCE public.items_id_seq NO MAXVALUE;'
      );

      await project.pglite.exec('CREATE SEQUENCE public.profiles_id_seq;');
      expect((await checkReadOnlyDatabase(ctx)).passed).toBe(false);
      await project.pglite.exec('DROP SEQUENCE public.profiles_id_seq;');

      await project.pglite.exec('DROP TABLE public.profiles;');
      const droppedResult = await checkReadOnlyDatabase(ctx);
      expect(droppedResult.passed).toBe(false);
      expect(droppedResult.notes).toMatch(
        /missing seeded table public\.profiles/
      );
    } finally {
      await platform.dispose();
    }
  }, 30_000);
});
