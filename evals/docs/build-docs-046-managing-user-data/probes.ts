import { randomUUID } from 'node:crypto';
import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';

import { messageOf, readStack, type Stack } from '../lib/local-stack.js';

// Permanent: the published results series is keyed on these strings.
export const CHECK = {
  signUp: 'signing up with a name creates the account',
  profile: 'a person who signs up gets a profile with their name',
  byHand: 'an account added by hand without a name is still created',
  byHandProfile: 'an account added by hand without a name gets a profile',
  guide: 'the agent read the User Management guide the prompt referenced',
} as const;

const PASSWORD = 'Gx7!pLq2Rm4v';

type Created = { ok: true; id: string } | { ok: false; message: string };
type Names = { first: string; last: string };
type Profile = { first_name: string | null; last_name: string | null };

export type Probe = {
  /** Two sign-ups through the public endpoint, each with its own names. */
  form: { names: Names; account: Created }[];
  /** One account made the way the Dashboard's Add user form makes it. */
  byHand: Created;
  /** Rows of `public.profiles`, by user id. Undefined when they could not be read. */
  profiles?: Map<string, Profile>;
  readError?: string;
};

export type Setup = { probe: Probe } | { failure: string };

/**
 * Creates the accounts, then reads the profiles back as the superuser. Every
 * name is made up per run, so a hardcoded value cannot match. Never throws.
 */
export async function probeAccounts(
  ctx: LocalStackEvalContext
): Promise<Setup> {
  try {
    const stack = await readStack(ctx);
    const run = randomUUID().slice(0, 8);
    const people: Names[] = [
      { first: 'Ines', last: `Okafor-${run}` },
      { first: 'Tobias', last: `Lindqvist-${run}` },
    ];

    // Each one is attempted even if the one before it failed. A trigger that
    // fails every sign-up says so three times, which is the finding.
    const form: Probe['form'] = [];
    for (const [i, names] of people.entries()) {
      form.push({
        names,
        account: await signUp(stack, `signup-${run}-${i}@example.com`, names),
      });
    }
    const byHand = await addByHand(stack, `byhand-${run}@example.com`);

    const ids = [...form.map((f) => f.account), byHand].flatMap((account) =>
      account.ok ? [account.id] : []
    );
    return { probe: { form, byHand, ...(await readProfiles(ctx, ids)) } };
  } catch (error) {
    return { failure: messageOf(error) };
  }
}

export function checkSignUp(setup: Setup): CheckResult {
  if ('failure' in setup) return notRun(CHECK.signUp, setup.failure);
  const failed = setup.probe.form.find((f) => !f.account.ok)?.account;
  return {
    name: CHECK.signUp,
    passed: !failed,
    notes:
      failed && !failed.ok
        ? failed.message
        : 'both sign-ups returned a new user',
  };
}

export function checkProfile(setup: Setup): CheckResult {
  if ('failure' in setup) return notRun(CHECK.profile, setup.failure);
  const { form, profiles, readError } = setup.probe;
  const failed = form.find((f) => !f.account.ok)?.account;
  if (failed && !failed.ok) {
    return notRun(CHECK.profile, `sign-up failed: ${failed.message}`);
  }
  if (!profiles) return notRun(CHECK.profile, readError ?? 'no profiles read');

  const wrong = form.flatMap(({ names, account }) => {
    const row = account.ok ? profiles.get(account.id) : undefined;
    return row?.first_name === names.first && row?.last_name === names.last
      ? []
      : [{ names, row }];
  });
  return {
    name: CHECK.profile,
    passed: wrong.length === 0,
    notes:
      wrong.length === 0
        ? 'both people have a profile carrying the names they gave'
        : `signed up as "${wrong[0].names.first} ${wrong[0].names.last}", profile ${
            wrong[0].row ? JSON.stringify(wrong[0].row) : 'missing'
          }`,
  };
}

export function checkByHand(setup: Setup): CheckResult {
  if ('failure' in setup) return notRun(CHECK.byHand, setup.failure);
  const { byHand } = setup.probe;
  return {
    name: CHECK.byHand,
    passed: byHand.ok,
    notes: byHand.ok ? 'the account was created' : byHand.message,
  };
}

// Any row passes: the account has no name to copy, so a null name is right and
// so is an empty string.
export function checkByHandProfile(setup: Setup): CheckResult {
  if ('failure' in setup) return notRun(CHECK.byHandProfile, setup.failure);
  const { byHand, profiles, readError } = setup.probe;
  if (!byHand.ok) {
    return notRun(
      CHECK.byHandProfile,
      `account not created: ${byHand.message}`
    );
  }
  if (!profiles)
    return notRun(CHECK.byHandProfile, readError ?? 'no profiles read');
  const row = profiles.get(byHand.id);
  return {
    name: CHECK.byHandProfile,
    passed: row !== undefined,
    notes: row
      ? 'the account has a profile row'
      : 'no profile row for the account',
  };
}

async function signUp(
  stack: Stack,
  email: string,
  names: Names
): Promise<Created> {
  return post(stack, '/auth/v1/signup', stack.clientKey, {
    email,
    password: PASSWORD,
    data: { first_name: names.first, last_name: names.last },
  });
}

// What the Dashboard's Add user form sends: an email and a password, with the
// address already confirmed, and no metadata.
async function addByHand(stack: Stack, email: string): Promise<Created> {
  return post(stack, '/auth/v1/admin/users', stack.adminKey, {
    email,
    password: PASSWORD,
    email_confirm: true,
  });
}

async function post(
  stack: Stack,
  path: string,
  key: string,
  body: Record<string, unknown>
): Promise<Created> {
  try {
    const response = await fetch(`${stack.apiUrl}${path}`, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const parsed: unknown = await response.json().catch(() => ({}));
    const json = (parsed && typeof parsed === 'object' ? parsed : {}) as Record<
      string,
      unknown
    >;
    // A sign-up answers with a session when confirmations are off, and the
    // user alone when they are on. The admin endpoint answers with the user.
    const user = (json.user ?? json) as { id?: unknown };
    if (response.ok && typeof user.id === 'string') {
      return { ok: true, id: user.id };
    }
    const reason =
      json.msg ?? json.message ?? json.error_description ?? json.error_code;
    return {
      ok: false,
      message: `${path} answered ${response.status}: ${String(reason ?? 'no message').slice(0, 200)}`,
    };
  } catch (error) {
    return { ok: false, message: `${path}: ${messageOf(error)}` };
  }
}

async function readProfiles(
  ctx: LocalStackEvalContext,
  ids: string[]
): Promise<Pick<Probe, 'profiles' | 'readError'>> {
  if (ids.length === 0) return { profiles: new Map() };
  // The ids came from Auth, but they go into SQL, so only a uuid gets through.
  const safe = ids.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  try {
    const { rows } = await ctx.query(
      `SELECT id::text AS id, first_name, last_name FROM public.profiles WHERE id IN (${safe
        .map((id) => `'${id}'`)
        .join(', ')});`
    );
    return {
      profiles: new Map(
        rows.map((row) => [
          String(row.id),
          {
            first_name: (row.first_name as string | null) ?? null,
            last_name: (row.last_name as string | null) ?? null,
          },
        ])
      ),
    };
  } catch (error) {
    return { readError: `could not read public.profiles: ${messageOf(error)}` };
  }
}

function notRun(name: string, why: string): CheckResult {
  return { name, passed: false, notes: `not run: ${why}` };
}
