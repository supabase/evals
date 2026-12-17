import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PARKED_HOSTED_EVAL_IDS } from './skip.js';

const FRAMEWORK_DIR = join(import.meta.dirname, '../../../apps/framework');
const CLI_EVALS_DIR = join(import.meta.dirname, '../../../evals/cli');

const list = (evalId: string): string[] =>
  JSON.parse(
    execFileSync(
      process.execPath,
      [
        '--import',
        'tsx/esm',
        'harness/run-eval.ts',
        'list',
        '--suite',
        'cli',
        '--eval',
        evalId,
      ],
      { cwd: FRAMEWORK_DIR, encoding: 'utf8' }
    )
  );

describe('parked hosted evals', () => {
  it.each([...PARKED_HOSTED_EVAL_IDS])(
    'parks an eval that exists: %s',
    (evalId) => {
      expect(existsSync(join(CLI_EVALS_DIR, evalId, 'PROMPT.md'))).toBe(true);
    }
  );

  it.each([
    'deploy-auth-001-push-config-change',
    'deploy-database-005-preview-branch-lifecycle',
    'resolve-cli-001-plan-gated-branch',
    'deploy-database-007-dump-before-push',
    'deploy-functions-002-deploy-and-call',
    'deploy-functions-004-download-edit-redeploy',
    'deploy-cli-001-login-and-link',
  ])(
    'lists no experiment for parked eval %s',
    (evalId) => {
      expect(list(evalId)).toEqual([]);
    },
    30_000
  );

  it('lists only Docker-backed experiments for an un-parked hosted eval', () => {
    const experiments = list('deploy-functions-003-set-and-list-secrets');
    expect(experiments).toContain('cli/codex-gpt-6-luna-cli-stable');
    expect(experiments.some((e) => e.endsWith('-cli-nodaemon'))).toBe(false);
    expect(experiments.some((e) => e.endsWith('-cli-absent'))).toBe(false);
  }, 30_000);
});
