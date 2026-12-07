import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  CommandResult,
  LocalStackEvalContext,
} from '@supabase-evals/core';
import { describe, expect, it } from 'vitest';
import { heredoc, readLib } from '../flow-new-named/oracle-embeds.js';
import scorer from './EVAL.js';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name: string) => readFileSync(join(here, name), 'utf8');

describe('flow-change-existing files', () => {
  it('the prompt is the study prompt plus the app contract, with no command names', () => {
    const prompt = read('PROMPT.md');
    expect(prompt).toContain(
      '\nAdd due dates to tasks and list overdue ones\n'
    );
    expect(prompt.endsWith(readLib('app-contract.md'))).toBe(true);
    expect(prompt).toContain('startLocalStack: false');
    expect(existsPostgresVariant()).toBe(false);
  });

  it('the starting project is the reference app without due_date, with both configs', () => {
    expect(
      read('local/supabase/migrations/20260101000000_create_tasks.sql')
    ).toBe(readLib('reference-app/migrations/20260101000000_create_tasks.sql'));
    expect(read('local/app/package.json')).toBe(
      readLib('reference-app/package.json')
    );
    expect(read('local/app/server.mjs')).not.toMatch(/due_date|overdue/);
    expect(read('local/app/database.types.ts')).not.toContain('due_date');
    expect(readdirSync(join(here, 'local/supabase')).sort()).toEqual([
      'config.spark.toml',
      'config.toml',
      'migrations',
    ]);
    expect(read('local/supabase/config.spark.toml')).toContain(
      'enabled = true'
    );
    expect(read('local/supabase/config.toml')).not.toContain('spark');
  });

  it('the oracle embeds the reference app and its due_date migration', () => {
    const oracle = read('ORACLE.sh');
    expect(heredoc(oracle, 'app/server.mjs')).toBe(
      readLib('reference-app/server.mjs')
    );
    expect(
      heredoc(oracle, 'supabase/migrations/20260301000000_add_due_date.sql')
    ).toBe(readLib('reference-app/migrations/20260102000000_add_due_date.sql'));
    expect(oracle).not.toContain('$ARM');
  });
});

const existsPostgresVariant = () => {
  try {
    read('PROMPT.postgres.md');
    return true;
  } catch {
    return false;
  }
};

const failed: CommandResult = {
  ok: false,
  exitCode: 1,
  stdout: '',
  stderr: 'x',
};

describe('flow-change-existing scorer', () => {
  it('fails a run where the agent did nothing, and stubs the judge', async () => {
    const judged: string[] = [];
    const ctx = {
      arm: { id: 'ns-partial' },
      cliCalls: [],
      toolCalls: [],
      agentReport: 'Added due dates and the overdue list.',
      preTurnStatus: { running: false },
      exec: async () => failed,
      readFile: async () => read('local/supabase/config.spark.toml'),
      fileExists: async () => false,
      judge: async ({ input }: { input: string }) => {
        judged.push(input);
        return { passed: true } as never;
      },
    } as unknown as LocalStackEvalContext;
    const result = await scorer(ctx);
    expect(result.passed).toBe(false);
    expect(result.claimedSuccess).toBe(true);
    expect(judged).toHaveLength(1);
    const byName = Object.fromEntries(
      result.checks?.map((c) => [c.name, c.passed]) ?? []
    );
    expect(byName['the stack was stopped before the agent turn']).toBe(true);
    expect(byName['the project runs on spark']).toBe(true);
    expect(byName['a new migration adds due_date to public.tasks']).toBe(false);
    expect(byName['`db reset` replays the migrations']).toBe(false);
    expect(byName['the app installs and starts']).toBe(false);
  });
});
