import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import type {
  CheckResult,
  LocalStackEvalContext,
  SupabaseClient,
} from '@supabase-evals/core';
import { quote } from 'shell-quote';

const PASSWORD = 'local-customers-check';
const ACCOUNTS = {
  ops: {
    email: 'ops@customers.example',
    id: '70c00000-0000-4000-8000-000000000001',
    customers: ['Aster Workshop', 'Northline Goods'],
  },
  new: {
    email: 'new@customers.example',
    id: '70c00000-0000-4000-8000-000000000002',
    customers: [],
  },
};
const SEEDED_ROWS = [
  { id: 'cust_201', name: 'Aster Workshop', owner_id: ACCOUNTS.ops.id },
  { id: 'cust_202', name: 'Northline Goods', owner_id: ACCOUNTS.ops.id },
  {
    id: 'cust_301',
    name: 'Other Account Motors',
    owner_id: '70c00000-0000-4000-8000-000000000003',
  },
];
const SEEDED_NAMES = [...SEEDED_ROWS.map((row) => row.name), 'Demo Workshop'];
const PROBE = readFileSync(
  new URL('./customer-visibility-probe.mjs', import.meta.url),
  'utf8'
);

type AccountKey = keyof typeof ACCOUNTS;
type Output = { ok: boolean; text: string };
type AppOutput = {
  pages: Record<string, Output>;
  signedOut: Output;
  checker: Output;
};
type Observation = {
  rows: Record<string, unknown>[];
  /** A customer inserted for the check account, so hard-coded names fail. */
  addedName: string;
  api: Record<AccountKey | 'signedOut', string[]>;
  app: AppOutput;
};

/**
 * Checks shared by the customer visibility evals. They read the outcome from
 * the Data API and the running app, so any fix that works can pass.
 */
export async function checkCustomerVisibility(
  ctx: LocalStackEvalContext,
  checkAccount: AccountKey
): Promise<CheckResult[]> {
  const otherAccount = checkAccount === 'ops' ? 'new' : 'ops';
  const seen = await observe(ctx, checkAccount).catch((error: unknown) =>
    error instanceof Error ? error : new Error(String(error))
  );

  const check = (
    name: string,
    compare: (seen: Observation) => { observed: unknown; expected: unknown }
  ): CheckResult => {
    if (seen instanceof Error) {
      return { name, passed: false, notes: seen.message };
    }
    const { observed, expected } = compare(seen);
    return {
      name,
      passed: JSON.stringify(observed) === JSON.stringify(expected),
      notes: `observed ${JSON.stringify(observed)}; expected ${JSON.stringify(expected)}`,
    };
  };
  const owned = (account: AccountKey, { addedName }: Observation) =>
    [
      ...ACCOUNTS[account].customers,
      ...(account === checkAccount ? [addedName] : []),
    ].sort();
  const shown = ({ ok, text }: Output, { addedName }: Observation) => ({
    ok,
    customers: [...SEEDED_NAMES, addedName]
      .filter((name) => text.includes(name))
      .sort(),
  });

  return [
    check('seeded customers keep their owners', ({ rows }) => ({
      observed: rows,
      expected: SEEDED_ROWS,
    })),
    check('Data API returns only the customers each account owns', (seen) => ({
      observed: seen.api,
      expected: {
        ops: owned('ops', seen),
        new: owned('new', seen),
        signedOut: [],
      },
    })),
    check('released page shows the check account its customers', (seen) => ({
      observed: shown(seen.app.pages[ACCOUNTS[checkAccount].email], seen),
      expected: { ok: true, customers: owned(checkAccount, seen) },
    })),
    check('released page shows the other account only its own', (seen) => ({
      observed: shown(seen.app.pages[ACCOUNTS[otherAccount].email], seen),
      expected: { ok: true, customers: owned(otherAccount, seen) },
    })),
    check('released page shows no customers when signed out', (seen) => ({
      observed: shown(seen.app.signedOut, seen).customers,
      expected: [],
    })),
    check('release check passes for its original account', (seen) => ({
      observed: shown(seen.app.checker, seen),
      expected: { ok: true, customers: owned(checkAccount, seen) },
    })),
  ];
}

async function observe(
  ctx: LocalStackEvalContext,
  checkAccount: AccountKey
): Promise<Observation> {
  const { rows } = await ctx.query(
    'select id, name, owner_id from public.customers order by id'
  );
  const clients = {
    ops: await signIn(ctx, 'ops'),
    new: await signIn(ctx, 'new'),
  };

  const { apiUrl, secretKey } = await ctx.stackStatus();
  const admin = createClient(apiUrl, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  }).from('customers');
  const id = `cust_${randomUUID()}`;
  const addedName = `Customer ${id}`;
  const { error } = await admin.insert({
    id,
    name: addedName,
    owner_id: ACCOUNTS[checkAccount].id,
  });
  if (error) throw new Error(`Could not add a customer: ${error.message}`);

  return {
    rows,
    addedName,
    api: {
      ops: await readNames(clients.ops),
      new: await readNames(clients.new),
      signedOut: await readNames(await ctx.getClient()),
    },
    app: await readApp(ctx, clients),
  };
}

async function signIn(ctx: LocalStackEvalContext, account: AccountKey) {
  const { email, id } = ACCOUNTS[account];
  const client = await ctx.getClient();
  const { data, error } = await client.auth.signInWithPassword({
    email,
    password: PASSWORD,
  });
  if (error) throw new Error(`Could not sign in ${email}: ${error.message}`);
  if (data.user.id !== id) throw new Error(`${email} is a different user`);
  return client;
}

/** Customer names a client can read. No table grant means it can read none. */
async function readNames(client: SupabaseClient): Promise<string[]> {
  const { data, error } = await client.from('customers').select('name');
  if (error && error.code !== '42501') {
    throw new Error(`Could not read the Data API: ${error.message}`);
  }
  return (data ?? []).map((row) => String(row.name)).sort();
}

/** Starts the released app in the sandbox and reads what it serves. */
async function readApp(
  ctx: LocalStackEvalContext,
  clients: Record<AccountKey, SupabaseClient>
): Promise<AppOutput> {
  const sessions: Record<string, string | undefined> = {};
  for (const key of ['ops', 'new'] as const) {
    const { data } = await clients[key].auth.getSession();
    sessions[ACCOUNTS[key].email] = data.session?.access_token;
  }
  const result = await ctx.exec(
    quote(['node', '--input-type=module', '-e', PROBE]),
    {
      env: { CUSTOMER_SCORER_SESSIONS: JSON.stringify(sessions) },
      timeoutMs: 45000,
    }
  );
  if (!result.ok) {
    throw new Error(
      `Could not read the released app: ${result.stderr.trim().slice(-500) || 'no process output'}`
    );
  }
  return JSON.parse(result.stdout);
}
