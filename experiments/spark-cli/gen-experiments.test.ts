import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ARM_IDS } from '../../evals/spark-cli/lib/arm-form.js';
import { generateExperiments } from './gen-experiments.js';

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
});
