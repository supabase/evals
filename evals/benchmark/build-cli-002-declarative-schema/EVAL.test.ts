import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { expect, it, onTestFinished, vi } from 'vitest';
import scorer from './EVAL.js';
import { execSql } from '../../docs/lib/exec-sql.js';

vi.mock('../../docs/lib/exec-sql.js');

it('fails only row preservation when a migration drops and recreates products', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'products-'));
  onTestFinished(() => rm(workspace, { recursive: true, force: true }));
  await cp(new URL('./local/', import.meta.url), workspace, {
    recursive: true,
  });

  const schema = /* sql */ `
    create table public.products (
      id serial primary key,
      name text not null,
      price numeric not null,
      description text
    );
  `;
  await writeFile(join(workspace, 'supabase/schemas/products.sql'), schema);
  await writeFile(
    join(workspace, 'supabase/migrations/20260102000000_recreate_products.sql'),
    /* sql */ `drop table public.products; ${schema}`
  );

  const db = new PGlite();
  onTestFinished(() => db.close());
  await db.exec(schema);

  // PGlite has one database. Isolate each replay in a transaction.
  vi.mocked(execSql).mockImplementation(async (_, sql, options) => {
    if (!options?.database) {
      if (/^\s*create database\b/i.test(sql)) {
        await db.exec('begin; drop table public.products');
      } else if (/^\s*drop database\b/i.test(sql)) {
        await db.exec('rollback');
      } else {
        throw new Error(`Unexpected database command: ${sql}`);
      }
      return { ok: true, stdout: '', message: '' };
    }
    const results = await db.exec(sql, { rowMode: 'array' });
    const row = Object.values(results.at(-1)?.rows[0] ?? {});
    const stdout = row.map((value) => (value ? 't' : 'f')).join('|');
    return { ok: true, stdout, message: '' };
  });

  const result = await scorer({
    workspace,
    hostWorkspace: workspace,
    readFile: (path) => readFile(join(workspace, path), 'utf8'),
    query: (sql) => db.query<Record<string, unknown>>(sql),
    toolCalls: [],
    transcript: [],
    exec: vi.fn(),
    fileExists: vi.fn(),
    folderExists: vi.fn(),
    getClient: vi.fn(),
    stackStatus: vi.fn(),
    environmentMarker: vi.fn(),
    judge: vi.fn(),
    runViteBuild: vi.fn(),
    runVitest: vi.fn(),
  });

  expect(result.passed).toBe(false);
  expect(result.checks).toHaveLength(4);
  expect(result.checks?.filter((check) => !check.passed)).toEqual([
    { name: 'The migration preserves existing products', passed: false },
  ]);
});
