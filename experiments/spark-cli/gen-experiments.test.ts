import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ARM_IDS } from '../../evals/spark-cli/lib/arm-form.js';
import {
  generateAaExperiments,
  generateExperiments,
} from './gen-experiments.js';

const here = dirname(fileURLToPath(import.meta.url));

describe('spark-cli experiments', () => {
  it('are 12 agent files and 6 oracle files, checked in as generated', () => {
    const generated = generateExperiments();
    expect(generated.size).toBe(18);
    const onDisk = readdirSync(here)
      .filter((name) => name.endsWith('.experiment.ts'))
      .sort();
    expect(onDisk).toEqual([...generated.keys()].sort());
    for (const [name, content] of generated) {
      expect(readFileSync(join(here, name), 'utf8'), name).toBe(content);
    }
  });

  it('run model agents from the baked agent image, and the oracle needs none', () => {
    for (const files of [generateExperiments(), generateAaExperiments()]) {
      for (const [name, content] of files) {
        expect(content.includes('bakedAgentClis: true'), name).toBe(
          !name.startsWith('oracle-')
        );
      }
    }
  });

  it('load, with the arm id their file name carries', async () => {
    for (const arm of ARM_IDS) {
      for (const prefix of [
        'claude-code-opus-5.5',
        'codex-gpt-6-luna',
        'oracle',
      ]) {
        const file = `${prefix}-${arm}.experiment.ts`;
        const { default: experiment } = await import(
          /* @vite-ignore */ join(here, file)
        );
        expect(experiment.localStack.armId, file).toBe(arm);
        expect(experiment.agent.id === 'oracle', file).toBe(
          prefix === 'oracle'
        );
        if (prefix !== 'oracle') expect(experiment.controlledTools).toBe(true);
      }
    }
  });

  it('has four A/A pilot files under aa/, checked in as generated, on the inplace build', async () => {
    const generated = generateAaExperiments();
    expect([...generated.keys()].sort()).toEqual([
      'claude-code-opus-5.5-a1.experiment.ts',
      'claude-code-opus-5.5-a2.experiment.ts',
      'codex-gpt-6-luna-a1.experiment.ts',
      'codex-gpt-6-luna-a2.experiment.ts',
    ]);
    for (const [name, content] of generated) {
      expect(readFileSync(join(here, 'aa', name), 'utf8'), name).toBe(content);
      const { default: experiment } = await import(
        /* @vite-ignore */ join(here, 'aa', name)
      );
      expect(experiment.localStack.armId).toBe(
        name.includes('-a1.') ? 'a1' : 'a2'
      );
      expect(experiment.controlledTools).toBe(true);
    }
  });
});
