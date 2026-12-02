import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { assertEvalRuntime, resolveEvalMode } from './run-eval.js';

describe('assertEvalRuntime', () => {
  const path = 'evals/docs/some-eval/PROMPT.md';

  it('throws when a local/ workspace is declared as interface: mcp', () => {
    expect(() => assertEvalRuntime(path, { interface: 'mcp' }, true)).toThrow(
      'expected cli'
    );
  });

  it('allows local/ with interface: cli, and no local/ with any interface', () => {
    expect(() =>
      assertEvalRuntime(path, { interface: 'cli' }, true)
    ).not.toThrow();
    expect(() =>
      assertEvalRuntime(path, { interface: 'mcp' }, false)
    ).not.toThrow();
  });

  it('allows interface: management-api with a hosted project, with or without local/', () => {
    const metadata = {
      interface: 'management-api',
      hostedProject: true,
    } as const;
    expect(() => assertEvalRuntime(path, metadata, true)).not.toThrow();
    expect(() => assertEvalRuntime(path, metadata, false)).not.toThrow();
  });

  it('throws when interface: management-api has no hosted project', () => {
    for (const hasLocal of [true, false]) {
      expect(() =>
        assertEvalRuntime(path, { interface: 'management-api' }, hasLocal)
      ).toThrow('not hostedProject: true');
    }
  });
});

describe('resolveEvalMode', () => {
  it('runs shell interfaces in the sandbox even without local/', () => {
    expect(resolveEvalMode('cli', false)).toBe('local-stack');
    expect(resolveEvalMode('management-api', false)).toBe('local-stack');
    expect(resolveEvalMode('mcp', false)).toBe('tools');
    expect(resolveEvalMode('mcp', true)).toBe('local-stack');
  });
});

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
