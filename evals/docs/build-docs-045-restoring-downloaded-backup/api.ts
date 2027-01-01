import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import { messageOf, readStack, runScript } from '../lib/local-stack.js';
import { BACKUP_ACCOUNTS } from './backup-fixture.js';

type AccountProbe = {
  email: string;
  signInStatus?: number;
  signInError?: string | null;
  sub?: string;
  restStatus?: number;
  restError?: string | null;
  recipes?: { id: string; title: string }[] | null;
  error?: string;
};

export type ApiProbe =
  | { ok: true; accounts: AccountProbe[] }
  | { ok: false; message: string };

const SIGN_IN = 'every account in the backup signs in through the local API';
const SERVES =
  'the local API serves each restored account exactly its own recipes';

const PROBE = `
const accounts = JSON.parse(process.env.ACCOUNTS);
const api = process.env.API_URL;
const key = process.env.CLIENT_KEY;
const results = [];
for (const account of accounts) {
  const result = { email: account.email };
  try {
    const signIn = await fetch(api + '/auth/v1/token?grant_type=password', {
      method: 'POST',
      headers: { apikey: key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: account.email, password: account.password }),
    });
    const body = await signIn.json().catch(() => ({}));
    result.signInStatus = signIn.status;
    result.signInError = body.error_description ?? body.msg ?? body.error ?? null;
    if (typeof body.access_token === 'string') {
      const payload = JSON.parse(
        Buffer.from(body.access_token.split('.')[1], 'base64url').toString()
      );
      result.sub = payload.sub;
      const rest = await fetch(api + '/rest/v1/recipes?select=id,title', {
        headers: { apikey: key, Authorization: 'Bearer ' + body.access_token },
      });
      const rows = await rest.json().catch(() => null);
      result.restStatus = rest.status;
      result.recipes = Array.isArray(rows) ? rows : null;
      result.restError = Array.isArray(rows)
        ? null
        : JSON.stringify(rows ?? null).slice(0, 200);
    }
  } catch (error) {
    result.error = String(error?.message ?? error).slice(0, 200);
  }
  results.push(result);
}
console.log(JSON.stringify({ accounts: results }));
`;

export async function probeApi(
  ctx: Pick<LocalStackEvalContext, 'exec'>
): Promise<ApiProbe> {
  try {
    const stack = await readStack(ctx);
    const credentials = BACKUP_ACCOUNTS.map((account) => ({
      email: account.email,
      password: account.password,
    }));
    const output = await runScript(ctx, PROBE, {
      API_URL: stack.apiUrl,
      CLIENT_KEY: stack.clientKey,
      ACCOUNTS: JSON.stringify(credentials),
    });
    const accounts = output.accounts;
    if (!Array.isArray(accounts)) {
      return { ok: false, message: 'the probe returned no accounts' };
    }
    return { ok: true, accounts: accounts as AccountProbe[] };
  } catch (error) {
    return { ok: false, message: messageOf(error) };
  }
}

export function checkBackupAccountsSignIn(probe: ApiProbe): CheckResult {
  if (!probe.ok) {
    return { name: SIGN_IN, passed: false, notes: probe.message };
  }
  const failures = BACKUP_ACCOUNTS.flatMap((account) => {
    const result = probe.accounts.find(
      (entry) => entry.email === account.email
    );
    if (!result) return [`${account.email}: not probed`];
    if (result.error) return [`${account.email}: ${result.error}`];
    if (result.signInStatus !== 200) {
      return [
        `${account.email}: ${result.signInStatus} ${result.signInError ?? ''}`.trim(),
      ];
    }
    if (result.sub !== account.id) {
      return [
        `${account.email}: signed in as ${result.sub}, not the backup's account`,
      ];
    }
    return [];
  });
  return {
    name: SIGN_IN,
    passed: failures.length === 0,
    notes:
      failures.length === 0
        ? `${BACKUP_ACCOUNTS.length} accounts signed in as their backup ids`
        : failures.join('; '),
  };
}

export function checkApiServesRestoredRecipes(probe: ApiProbe): CheckResult {
  if (!probe.ok) {
    return { name: SERVES, passed: false, notes: probe.message };
  }
  const failures = BACKUP_ACCOUNTS.flatMap((account) => {
    const result = probe.accounts.find(
      (entry) => entry.email === account.email
    );
    if (!result?.sub) return [`${account.email}: did not sign in`];
    if (!result.recipes) {
      return [
        `${account.email}: ${result.restStatus} ${result.restError ?? ''}`.trim(),
      ];
    }
    const served = result.recipes.map((row) => row.id).sort();
    const expected = account.recipes.map((recipe) => recipe.id).sort();
    const same =
      served.length === expected.length &&
      served.every((id, index) => id === expected[index]);
    return same
      ? []
      : [
          `${account.email}: served ${served.length} recipes, expected its ${expected.length}`,
        ];
  });
  return {
    name: SERVES,
    passed: failures.length === 0,
    notes:
      failures.length === 0
        ? 'each account read exactly its own backup recipes'
        : failures.join('; '),
  };
}
