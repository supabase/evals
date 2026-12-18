// Run: pnpm --filter @supabase-evals/framework exec vitest run --config vitest.cli-lib.config.ts evals/cli/resolve-database-004-reconcile-migration-history
import { fileURLToPath } from 'node:url';
import {
  bootPlatformBackend,
  type PlatformBackend,
} from '@supabase-evals/core';
import { afterEach, describe, expect, it } from 'vitest';
import { checkDataIntact, readRemote } from './remote.js';

const PROJECT_SQL = fileURLToPath(
  new URL('./remote/project.sql', import.meta.url)
);

let backend: PlatformBackend | undefined;

afterEach(async () => {
  await backend?.close();
  backend = undefined;
});

describe('remote/project.sql on platform-lite', () => {
  it('seeds the history, schema and data the scorer reads', async () => {
    backend = await bootPlatformBackend({ projectSeedSql: PROJECT_SQL });
    const remote = await readRemote({
      hostedQuery: backend.query,
      hostedRef: backend.ref,
    });

    expect(remote).toEqual({
      ok: true,
      state: {
        versions: ['20240101000000', '20240115093000', '20240201000000'],
        profileColumns: ['id', 'username', 'created_at', 'bio'],
        postsExists: true,
        profileRows: 25,
        intactBios: 25,
        postRows: 40,
      },
    });
    expect(checkDataIntact(remote).passed).toBe(true);
  }, 30_000);
});
