import { join } from 'node:path';
import {
  oracleAgent,
  platformLiteRuntime,
  type ExperimentConfig,
} from '@supabase-evals/core';
import { localStackRuntime } from '@supabase-evals/sandbox';
import { describe, expect, it } from 'vitest';
import {
  loadEvalManifest,
  readPromptBody,
  skipEvalReason,
} from '../run-eval.js';

const scenario = join(
  import.meta.dirname,
  'fixtures/oracle-aa/scenarios/oracle-migration-new'
);

const armConfig = (armId: string): ExperimentConfig => ({
  agent: oracleAgent(),
  runtime: platformLiteRuntime({ mcpServers: [] }),
  localStack: localStackRuntime({ armId }),
  skills: [],
});

describe('arm-aware eval selection', () => {
  it('reads PROMPT.<armId>.md only for that arm', async () => {
    const ev = (await loadEvalManifest(scenario, 'cli'))!;
    const base = readPromptBody(ev);
    expect(base).toMatch(/^Create a migration named `create_notes`/);
    expect(readPromptBody(ev, 'a1')).toBe(base);
    expect(readPromptBody(ev, 'a2')).toMatch(/^Arm a2 wording:/);
  });

  it('skips an arm the scenario’s arms: list excludes', async () => {
    const ev = (await loadEvalManifest(scenario, 'cli'))!;
    expect(skipEvalReason(ev, armConfig('a1'))).toBeUndefined();
    const limited = { ...ev, metadata: { ...ev.metadata, arms: ['a2'] } };
    expect(skipEvalReason(limited, armConfig('a1'))).toBe(
      'arms: a2 excludes a1'
    );
    expect(skipEvalReason(limited, armConfig('a2'))).toBeUndefined();
  });
});
