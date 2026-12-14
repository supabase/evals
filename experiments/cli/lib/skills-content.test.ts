import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { EvalMetadata } from '@supabase-evals/core';
import { describe, expect, it } from 'vitest';
import {
  SKILLS_CONTENT_EVALS,
  UNSCORABLE_EVALS,
  skipUnlessTopicEval,
} from './skills-content.js';

const metadata: EvalMetadata = {
  stage: 'build',
  product: ['database'],
  topic: ['sdk'],
  interface: 'cli',
};

describe('SKILLS_CONTENT_EVALS', () => {
  it.each(Object.keys(SKILLS_CONTENT_EVALS))(
    '%s exists under evals/cli',
    (id) => {
      const dir = new URL(`../../../evals/cli/${id}/`, import.meta.url);
      expect(existsSync(fileURLToPath(new URL('PROMPT.md', dir)))).toBe(true);
    }
  );

  it('only marks mapped evals unscorable', () => {
    for (const id of UNSCORABLE_EVALS) {
      expect(Object.hasOwn(SKILLS_CONTENT_EVALS, id)).toBe(true);
    }
  });
});

describe('skipUnlessTopicEval', () => {
  const skip = skipUnlessTopicEval('migrations');

  it('runs the scorable evals of the topic', () => {
    expect(
      skip({ id: 'build-database-005-apply-schema-change', metadata })
    ).toBe(false);
  });

  it('skips unscorable evals of the topic', () => {
    expect(
      skip({ id: 'resolve-database-004-reconcile-migration-history', metadata })
    ).toBe(true);
  });

  it('skips evals of other topics, unknown evals and inherited keys', () => {
    expect(skip({ id: 'build-database-002-stack-lifecycle', metadata })).toBe(
      true
    );
    expect(skip({ id: 'not-an-eval', metadata })).toBe(true);
    expect(skip({ id: 'toString', metadata })).toBe(true);
  });
});
