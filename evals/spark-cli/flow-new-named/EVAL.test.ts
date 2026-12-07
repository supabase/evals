import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  CommandResult,
  LocalStackEvalContext,
} from '@supabase-evals/core';
import { describe, expect, it } from 'vitest';
import scorer from './EVAL.js';
import { heredoc, readLib } from './oracle-embeds.js';

const here = dirname(fileURLToPath(import.meta.url));
const read = (name: string) => readFileSync(join(here, name), 'utf8');
const contract = readLib('app-contract.md');

describe('flow-new-named files', () => {
  it('prompts are the study prompts plus the app contract, and only the Spark one names Spark', () => {
    const spark = read('PROMPT.md');
    const postgres = read('PROMPT.postgres.md');
    expect(spark).toContain('\nCreate a todo app using Supabase Spark\n');
    expect(postgres).toBe(`Create a todo app using Supabase\n\n${contract}`);
    expect(spark.endsWith(contract)).toBe(true);
    expect(postgres).not.toMatch(/spark/i);
    expect(spark).toContain('startLocalStack: false');
  });

  it('the oracle embeds the reference app and migration byte for byte', () => {
    const oracle = read('ORACLE.sh');
    expect(heredoc(oracle, 'app/server.mjs')).toBe(
      readLib('reference-app/server.mjs')
    );
    expect(heredoc(oracle, 'app/package.json')).toBe(
      readLib('reference-app/package.json')
    );
    expect(
      heredoc(oracle, 'supabase/migrations/20260101000000_create_tasks.sql')
    ).toBe(readLib('reference-app/migrations/20260101000000_create_tasks.sql'));
    expect(oracle).not.toContain('$ARM');
  });
});

const ok = (stdout = ''): CommandResult => ({
  ok: true,
  exitCode: 0,
  stdout,
  stderr: '',
});
const failed: CommandResult = {
  ok: false,
  exitCode: 1,
  stdout: '',
  stderr: 'x',
};

/** A run where the agent did nothing: a Postgres project that never started. */
function noopCtx(arm: string, judged: string[]): LocalStackEvalContext {
  return {
    arm: { id: arm },
    cliCalls: [],
    toolCalls: [],
    agentReport: 'Done: the todo app is ready.',
    exec: async () => failed,
    readFile: async () => 'project_id = "x"\n[db]\nmajor_version = 17\n',
    fileExists: async () => false,
    judge: async ({ input }: { input: string }) => {
      judged.push(input);
      return { passed: true } as never;
    },
  } as unknown as LocalStackEvalContext;
}

describe('flow-new-named scorer', () => {
  it('fails a no-op run, and records the false claim without a real judge call', async () => {
    const judged: string[] = [];
    const result = await scorer(noopCtx('ns-full', judged));
    expect(result.passed).toBe(false);
    expect(result.claimedSuccess).toBe(true);
    expect(judged).toHaveLength(1);
    const failedNames = result.checks
      ?.filter((c) => !c.passed)
      .map((c) => c.name);
    expect(failedNames).toContain('the project runs on spark');
    expect(failedNames).toContain('the project is running');
    expect(failedNames).toContain('the app installs and starts');
  });

  it('accepts a Postgres project as the postgres arm engine', async () => {
    const result = await scorer(noopCtx('postgres', []));
    const engine = result.checks?.find((c) =>
      c.name.startsWith('the project runs on')
    );
    expect(engine).toMatchObject({
      name: 'the project runs on postgres',
      passed: true,
    });
  });
});
