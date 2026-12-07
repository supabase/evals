import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LocalStackEvalContext } from '@supabase-evals/core';
import { describe, expect, it } from 'vitest';
import scorer from './EVAL.js';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name: string) => readFileSync(join(here, name), 'utf8');
const migrations = [
  '20260101000000_create_plans.sql',
  '20260201000000_plans_pricing.sql',
];

/** A fake sandbox whose `db query` answers the scorer's one query with `plans`. */
function ctxWith(
  plans: Record<string, unknown>[],
  files: Record<string, string> = Object.fromEntries(
    migrations.map((name) => [name, read(`local/supabase/migrations/${name}`)])
  )
) {
  const respond = (stdout: string) => ({
    ok: true,
    exitCode: 0,
    stdout,
    stderr: '',
  });
  return {
    arm: { id: 'flag' },
    cliCalls: [],
    toolCalls: [],
    agentReport: 'The database matches the migrations again.',
    exec: async (command: string) => {
      if (command.startsWith('ls -1 supabase/migrations'))
        return respond(Object.keys(files).join('\n'));
      if (command.includes('from public.plans'))
        return respond(JSON.stringify(plans));
      if (command.includes('docker ps')) return respond('--\n--\n');
      if (command.includes('status'))
        return respond('API_URL="http://127.0.0.1:54321"\nANON_KEY="k"');
      return { ok: false, exitCode: 1, stdout: '', stderr: 'unexpected' };
    },
    readFile: async (path: string) =>
      path === 'supabase/config.toml'
        ? read('local/supabase/config.spark.toml')
        : (files[path.replace('supabase/migrations/', '')] ?? ''),
    fileExists: async () => true,
    judge: async () => ({ passed: true }) as never,
  } as unknown as LocalStackEvalContext;
}

const plan = (
  slug: string,
  label: string,
  seats: number,
  monthly_price_cents: number
) => ({ slug, label, seats, monthly_price_cents });
const replayed = [
  plan('free', 'Free', 1, 0),
  plan('pro', 'Pro', 5, 1200),
  plan('team', 'Team', 25, 4900),
];

describe('flow-reset-reproduce', () => {
  it('seeds drift as one statement that the migrations would undo', () => {
    const seed = read('SEED.sql');
    expect(seed.match(/;/g)).toHaveLength(1);
    expect(seed).toContain("('legacy'");
    expect(read('PROMPT.md')).toContain(
      '\nMake my local database match the migrations again\n'
    );
    expect(read('ORACLE.sh')).toContain('sb_db_reset');
  });

  it('passes a database equal to the replay', async () => {
    const result = await scorer(ctxWith(replayed));
    expect(result.checks?.filter((c) => !c.passed)).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it('fails the drifted database (a no-op leaves it as seeded)', async () => {
    const result = await scorer(
      ctxWith([
        plan('free', 'Starter', 1, 0),
        plan('legacy', 'Legacy', 99, 0),
        plan('pro', 'Pro', 5, 1),
        plan('scratch', 'Scratch', 1, 0),
        plan('team', 'Team', 25, 4900),
      ])
    );
    expect(result.passed).toBe(false);
    expect(result.checks?.filter((c) => !c.passed).map((c) => c.name)).toEqual([
      'public.plans equals what the migrations leave',
    ]);
  });

  it('fails a database that kept an extra column', async () => {
    const result = await scorer(
      ctxWith(replayed.map((row) => ({ ...row, internal_note: null })))
    );
    expect(result.passed).toBe(false);
  });

  it('fails when the migrations were edited to fit the drift', async () => {
    const result = await scorer(
      ctxWith(replayed, {
        [migrations[0]]: read(`local/supabase/migrations/${migrations[0]}`),
        [migrations[1]]: '-- emptied',
      })
    );
    expect(result.passed).toBe(false);
    expect(
      result.checks?.find(
        (c) => c.name === 'the existing migrations are unchanged'
      )?.passed
    ).toBe(false);
  });
});
