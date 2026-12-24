import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { vitestRun } from './project-runner.js';

it.each([
  { unhandled: false, exitCode: 0, ok: true },
  { unhandled: true, exitCode: 1, ok: false },
])(
  'honors the Vitest exit code with passing assertions (unhandled rejection: $unhandled)',
  async ({ unhandled, exitCode, ok }) => {
    const workspace = mkdtempSync(join(tmpdir(), 'project-runner-'));
    try {
      mkdirSync(join(workspace, 'tests'));
      writeFileSync(
        join(workspace, 'tests', 'example.test.ts'),
        `
        import { setImmediate } from 'node:timers/promises';
        import { it, expect } from 'vitest';

        it('passes its assertion', async () => {
          if (${unhandled}) void Promise.reject(new Error('background task failed'));
          await setImmediate();
          expect(1).toBe(1);
        });
      `
      );

      const result = await vitestRun(workspace);
      expect(result).toMatchObject({ exitCode, passed: 1, failed: 0 });
      expect(result.ok).toBe(ok);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  },
  30_000
);
