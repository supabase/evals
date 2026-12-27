// Run: pnpm --filter @supabase-evals/framework exec vitest run --config vitest.cli-lib.config.ts evals/cli/deploy-database-006-push-and-verify-remote
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  bootPlatformBackend,
  type PlatformBackend,
} from '@supabase-evals/core';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkMigrationRecorded,
  checkRemoteData,
  checkRemoteSchema,
  readData,
  readHistory,
  readSchema,
} from './remote.js';
import {
  BASE_MIGRATION_VERSION,
  PLANS_MIGRATION_FILE,
  PLANS_MIGRATION_VERSION,
} from './seed.js';

const PROJECT_SQL = fileURLToPath(
  new URL('./remote/project.sql', import.meta.url)
);

const PLANS_MIGRATION = readFileSync(
  new URL(
    `./local/supabase/migrations/${PLANS_MIGRATION_FILE}`,
    import.meta.url
  ),
  'utf8'
);

let backend: PlatformBackend | undefined;

afterEach(async () => {
  await backend?.close();
  backend = undefined;
});

async function boot() {
  backend = await bootPlatformBackend({ projectSeedSql: PROJECT_SQL });
  return { hostedQuery: backend.query, hostedRef: backend.ref };
}

describe('remote/project.sql on platform-lite', () => {
  it('seeds a project the three hosted checks fail until the migration runs', async () => {
    const ctx = await boot();

    const history = await readHistory(ctx);
    expect(history).toEqual({ ok: true, value: [BASE_MIGRATION_VERSION] });
    expect(checkMigrationRecorded(history).passed).toBe(false);
    expect(checkRemoteSchema(await readSchema(ctx)).passed).toBe(false);
    expect(checkRemoteData(await readData(ctx)).passed).toBe(false);
  }, 30_000);

  it('passes the hosted checks once the plans migration has run and been recorded', async () => {
    const ctx = await boot();
    await backend?.query(PLANS_MIGRATION);
    const name = PLANS_MIGRATION_FILE.replace(
      `${PLANS_MIGRATION_VERSION}_`,
      ''
    ).replace(/\.sql$/, '');
    await backend?.query(
      `insert into supabase_migrations.schema_migrations (version, name) values ('${PLANS_MIGRATION_VERSION}', '${name}')`
    );

    expect(checkMigrationRecorded(await readHistory(ctx))).toMatchObject({
      passed: true,
    });
    expect(checkRemoteSchema(await readSchema(ctx))).toMatchObject({
      passed: true,
    });
    expect(checkRemoteData(await readData(ctx))).toMatchObject({
      passed: true,
      notes: '24 profiles, 6 paid, 6 on pro, 18 on free',
    });
  }, 30_000);
});
