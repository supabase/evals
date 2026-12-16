import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('smoke selection', () => {
  it('plans eligible experiments in every suite and honors filters', () => {
    const plan = (...args: string[]) =>
      execFileSync(
        process.execPath,
        [
          '--import',
          'tsx/esm',
          'harness/run-eval.ts',
          '--smoke',
          '--dry',
          ...args,
        ],
        { cwd: import.meta.dirname + '/..', encoding: 'utf8' }
      );
    const all = plan();
    for (const suite of ['benchmark', 'regression', 'docs', 'cli']) {
      expect(all).toContain(`PLAN ${suite}/`);
    }
    expect(all).toContain('PLAN cli/codex-gpt-6-luna-cli-absent x');
    expect(all).toContain('PLAN cli/codex-gpt-6-luna-cli-nodaemon x');

    const filtered = plan(
      '--suite',
      'regression',
      '--eval',
      'resolve-dataapi-002-secure-default-grants'
    );
    expect(filtered).toContain('PLAN regression/');
    expect(filtered).toContain(' x resolve-dataapi-002-secure-default-grants ');
    expect(filtered).not.toContain('PLAN benchmark/');
  }, 15000);
});

describe('experiment selection', () => {
  it('infers the suite, pairs each suite, and rejects missing names', () => {
    const plan = (...args: string[]) =>
      execFileSync(
        process.execPath,
        ['--import', 'tsx/esm', 'harness/run-eval.ts', '--dry', ...args],
        {
          cwd: import.meta.dirname + '/..',
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );
    const single = plan(
      '--eval',
      'resolve-dataapi-001-empty-results',
      '--experiment',
      'codex-gpt-6-luna'
    );
    expect(single).toContain(
      'PLAN benchmark/codex-gpt-6-luna x resolve-dataapi-001-empty-results'
    );
    expect(single).not.toContain('PLAN regression/');

    const both = plan(
      '--suite',
      'benchmark,regression',
      '--experiment',
      'codex-gpt-6-luna'
    );
    expect(both).toContain('PLAN benchmark/codex-gpt-6-luna x');
    expect(both).toContain('PLAN regression/codex-gpt-6-luna x');
    expect(() =>
      plan('--suite', 'benchmark,regression', '--experiment', 'grok-4.7')
    ).toThrow('regression/grok-4.7');
  }, 15000);
});

describe('parked hosted evals', () => {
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
        { cwd: import.meta.dirname + '/..', encoding: 'utf8' }
      )
    );

  it.each([
    'deploy-auth-001-push-config-change',
    'deploy-database-005-preview-branch-lifecycle',
    'resolve-cli-001-plan-gated-branch',
    'deploy-database-007-dump-before-push',
    'deploy-functions-002-deploy-and-call',
    'deploy-functions-004-download-edit-redeploy',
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
