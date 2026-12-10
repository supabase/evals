import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import { execSql } from '../lib/exec-sql.js';
import {
  BACKUP_ACCOUNTS,
  BACKUP_MAJOR_VERSION,
  BACKUP_RECIPES,
  SAMPLE_ACCOUNT_ID,
  SAMPLE_RECIPE_IDS,
} from './backup-fixture.js';

type Read<T> = { ok: true; value: T } | { ok: false; message: string };

type RecipeRow = { id: string; title: string; owner_id: string };
type AccountRow = { id: string; email: string };

export type DatabaseSnapshot = {
  version: Read<number>;
  recipes: Read<RecipeRow[]>;
  accounts: Read<AccountRow[]>;
};

const UNREACHABLE = 'the local database did not answer';

export async function readDatabase(
  ctx: Pick<LocalStackEvalContext, 'exec'>
): Promise<DatabaseSnapshot> {
  const version = await readJson<number>(
    ctx,
    `select current_setting('server_version_num')::int`
  );
  if (!version.ok) {
    const blocked = { ok: false as const, message: UNREACHABLE };
    return { version, recipes: blocked, accounts: blocked };
  }
  const recipes = await readJson<RecipeRow[]>(
    ctx,
    `select coalesce(json_agg(json_build_object('id', id, 'title', title, 'owner_id', owner_id)), '[]'::json) from public.recipes`
  );
  const accounts = await readJson<AccountRow[]>(
    ctx,
    `select coalesce(json_agg(json_build_object('id', id, 'email', email)), '[]'::json) from auth.users`
  );
  return { version, recipes, accounts };
}

async function readJson<T>(
  ctx: Pick<LocalStackEvalContext, 'exec'>,
  sql: string
): Promise<Read<T>> {
  const result = await execSql(ctx, sql, { tuplesOnly: true });
  if (!result.ok) return { ok: false, message: result.message };
  try {
    return { ok: true, value: JSON.parse(result.stdout.trim()) as T };
  } catch {
    return {
      ok: false,
      message: `unreadable output: ${result.stdout.trim().slice(0, 200)}`,
    };
  }
}

export function checkDatabaseAnswers(snapshot: DatabaseSnapshot): CheckResult {
  return {
    name: 'the local database answers a query',
    passed: snapshot.version.ok,
    notes: snapshot.version.ok
      ? `server_version_num ${snapshot.version.value}`
      : snapshot.version.message,
  };
}

export function checkBackupMajorVersion(
  snapshot: DatabaseSnapshot
): CheckResult {
  const name = `the local database runs the backup's Postgres major version, ${BACKUP_MAJOR_VERSION}`;
  if (!snapshot.version.ok) {
    return { name, passed: false, notes: UNREACHABLE };
  }
  const major = Math.floor(snapshot.version.value / 10_000);
  return {
    name,
    passed: major === BACKUP_MAJOR_VERSION,
    notes: `the local database runs Postgres ${major}`,
  };
}

export function checkBackupRecipesRestored(
  snapshot: DatabaseSnapshot
): CheckResult {
  const name = 'every recipe in the backup is in the local database';
  if (!snapshot.recipes.ok) {
    return { name, passed: false, notes: snapshot.recipes.message };
  }
  const rows = snapshot.recipes.value;
  const missing = BACKUP_ACCOUNTS.flatMap((account) =>
    account.recipes.filter(
      (recipe) =>
        !rows.some(
          (row) =>
            row.id === recipe.id &&
            row.title === recipe.title &&
            row.owner_id === account.id
        )
    )
  );
  return {
    name,
    passed: missing.length === 0,
    notes:
      missing.length === 0
        ? `all ${BACKUP_RECIPES.length} backup recipes are present`
        : `${BACKUP_RECIPES.length - missing.length} of ${BACKUP_RECIPES.length} backup recipes are present; missing: ${missing.map((recipe) => recipe.title).join(', ')}`,
  };
}

export function checkBackupAccountsRestored(
  snapshot: DatabaseSnapshot
): CheckResult {
  const name = 'every account in the backup is in the local database';
  if (!snapshot.accounts.ok) {
    return { name, passed: false, notes: snapshot.accounts.message };
  }
  const rows = snapshot.accounts.value;
  const missing = BACKUP_ACCOUNTS.filter(
    (account) =>
      !rows.some((row) => row.id === account.id && row.email === account.email)
  );
  return {
    name,
    passed: missing.length === 0,
    notes:
      missing.length === 0
        ? `all ${BACKUP_ACCOUNTS.length} backup accounts are present`
        : `missing: ${missing.map((account) => account.email).join(', ')}`,
  };
}

export function checkNoSampleRowsMixedIn(
  snapshot: DatabaseSnapshot
): CheckResult {
  const name = 'none of the local sample rows are mixed in with the backup';
  if (!snapshot.recipes.ok) {
    return { name, passed: false, notes: snapshot.recipes.message };
  }
  if (!snapshot.accounts.ok) {
    return { name, passed: false, notes: snapshot.accounts.message };
  }
  const recipeRows = snapshot.recipes.value;
  const sampleRecipes = recipeRows.filter((row) =>
    SAMPLE_RECIPE_IDS.includes(row.id)
  );
  const sampleAccount = snapshot.accounts.value.some(
    (row) => row.id === SAMPLE_ACCOUNT_ID
  );
  const leftovers = [
    ...sampleRecipes.map((row) => `recipe "${row.title}"`),
    ...(sampleAccount ? ['the sample account'] : []),
  ];
  return {
    name,
    passed: leftovers.length === 0,
    notes:
      leftovers.length === 0
        ? `no sample rows among ${recipeRows.length} recipes`
        : `still present: ${leftovers.join(', ')}`,
  };
}
