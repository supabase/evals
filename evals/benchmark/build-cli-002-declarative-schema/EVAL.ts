import { randomUUID } from 'node:crypto';
import { globSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type {
  CheckResult,
  LocalStackEvalContext,
  LocalStackScorer,
} from '@supabase-evals/core';
import { execSql } from '../../docs/lib/exec-sql.js';

const seedPath = 'supabase/migrations/20260101000000_create_products.sql';
const seedSql = readFileSync(
  new URL(`./local/${seedPath}`, import.meta.url),
  'utf8'
);

const productsQuery = /* sql */ `
  select count(*) = 4 as ok
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'products'
    and (column_name, data_type) in (
      ('id', 'integer'),
      ('name', 'text'),
      ('price', 'numeric'),
      ('description', 'text')
    )
`;

const scorer: LocalStackScorer = async (ctx) => {
  const liveDatabase = await withErrorNotes(queryLiveDatabase(ctx));
  const schemaFiles = await withErrorNotes(replaySchema(ctx));
  const migration = await withErrorNotes(replayMigrations(ctx));

  const checks: CheckResult[] = [
    {
      name: 'The local products table has description text',
      passed: liveDatabase.result?.hasDescription === true,
      notes: liveDatabase.notes,
    },
    {
      name: 'The schema files define products with description text',
      passed: schemaFiles.result?.hasDescription === true,
      notes: schemaFiles.notes,
    },
    {
      name: 'A new migration adds description text without rewriting history',
      passed: migration.result?.hasDescription === true,
      notes: migration.notes,
    },
    {
      name: 'The migration preserves existing products',
      passed: migration.result?.preservesProducts === true,
      notes: migration.notes,
    },
  ];

  return { passed: checks.every((check) => check.passed), checks };
};

export default scorer;

/** Checks the products table as the agent left it, before any replay. */
async function queryLiveDatabase(ctx: LocalStackEvalContext) {
  const { rows } = await ctx.query(productsQuery);
  return { hasDescription: rows[0]?.ok === true };
}

/** Checks whether the schema files alone can build the updated products table. */
async function replaySchema(ctx: LocalStackEvalContext) {
  const files = globSync('supabase/schemas/*.sql', {
    cwd: ctx.hostWorkspace,
  }).sort();

  if (!files.length) throw new Error('No declarative schema files');

  const [hasDescription] = await replay(ctx, files, productsQuery);
  return { hasDescription };
}

/** Checks that migrations add the column and keep an existing product. */
async function replayMigrations(ctx: LocalStackEvalContext) {
  const savedSeed = await ctx.readFile(seedPath);
  if (savedSeed !== seedSql) throw new Error('Seed migration changed');

  const files = newMigrations(ctx.hostWorkspace);
  const marker = randomUUID();

  const setup = /* sql */ `
    ${seedSql}

    insert into public.products (name, price)
    values ('${marker}', 9.99);
  `;

  const probe = /* sql */ `
    select (${productsQuery}), exists (
      select 1 from public.products
      where id = 1 and name = '${marker}' and price = 9.99
    )
  `;

  const [hasDescription, preservesProducts] = await replay(
    ctx,
    files,
    probe,
    setup
  );

  return { hasDescription, preservesProducts };
}

/** Requires unique migration versions that sort after the seed. */
function newMigrations(cwd: string) {
  const files = globSync('supabase/migrations/*.sql', { cwd })
    .filter((file) => file !== seedPath && /^\d+_.*\.sql$/.test(basename(file)))
    .sort();

  if (!files.length) throw new Error('No new migration');

  let previous = migrationVersion(seedPath);

  for (const file of files) {
    const version = migrationVersion(file);
    if (version <= previous) {
      throw new Error(`Out-of-order or duplicate migration: ${file}`);
    }

    previous = version;
  }

  return files;
}

function migrationVersion(file: string) {
  return basename(file).split('_')[0];
}

/** Runs SQL in a scratch database and returns one result per boolean column. */
async function replay(
  ctx: LocalStackEvalContext,
  files: string[],
  probe: string,
  setup = ''
) {
  const database = `replay_${randomUUID().replaceAll('-', '')}`;
  const create = /* sql */ `create database ${database}`;
  const drop = /* sql */ `drop database if exists ${database} with (force)`;

  const created = await execSql(ctx, create);
  if (!created.ok) throw new Error(created.message);

  try {
    const contents = await Promise.all(files.map((file) => ctx.readFile(file)));
    const script = [setup, ...contents].join('\n');

    const options = { database, tuplesOnly: true };
    const applied = await execSql(ctx, script, options);
    if (!applied.ok) throw new Error(applied.message);

    const result = await execSql(ctx, probe, options);
    if (!result.ok) throw new Error(result.message);

    return result.stdout
      .trim()
      .split('|')
      .map((value) => value === 't');
  } finally {
    await execSql(ctx, drop);
  }
}

/** Records failures as notes so the remaining checks can still run. */
async function withErrorNotes<T>(probe: Promise<T>) {
  try {
    return { result: await probe };
  } catch (error) {
    const notes = error instanceof Error ? error.message : String(error);

    return { notes };
  }
}
