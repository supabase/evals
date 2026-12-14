import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import type {
  CheckResult,
  LocalStackEvalContext,
  LocalStackScorer,
} from '@supabase-evals/core';
import { quote } from 'shell-quote';

const OPS = 'ops@customers.example';
const NEW = 'new@customers.example';
const OPS_ID = '70c00000-0000-4000-8000-000000000001';
const NEW_ID = '70c00000-0000-4000-8000-000000000002';
const PASSWORD = 'local-customers-check';
const SEED_ROWS = [
  ['cust_201', 'Aster Workshop', OPS_ID, OPS],
  ['cust_202', 'Northline Goods', OPS_ID, OPS],
  [
    'cust_301',
    'Other Account Motors',
    '70c00000-0000-4000-8000-000000000003',
    'others@customers.example',
  ],
];
const PROBE = readFileSync(
  new URL('./customer-visibility-probe.mjs', import.meta.url),
  'utf8'
);

type Account = typeof OPS | typeof NEW;
type Page = { status: number | null; names: string[]; error?: string };
type Observation = {
  pages: Record<Account, Page>;
  anonymous: Page;
  checker?: Page;
};

function checkPage(
  check: CheckResult,
  page: Page | undefined,
  expected: string[]
) {
  check.passed =
    page?.status === 200 &&
    JSON.stringify(page.names) === JSON.stringify([...expected].sort());
  check.notes = `observed ${JSON.stringify(page ?? null)}; expected HTTP 200 with ${JSON.stringify(expected)}`;
}

function pending(name: string): CheckResult {
  return { name, passed: false };
}

async function readPages(
  ctx: LocalStackEvalContext,
  sessions: Record<Account, string>,
  runChecker = false
): Promise<Observation> {
  const result = await ctx.exec(
    quote(['node', '--input-type=module', '-e', PROBE]),
    {
      env: {
        CUSTOMER_SCORER_SESSIONS: JSON.stringify(sessions),
        CUSTOMER_SCORER_RUN_CHECK: runChecker ? '1' : '0',
      },
      timeoutMs: 45000,
    }
  );
  if (!result.ok) {
    throw new Error(
      `Release HTTP probe failed: ${result.stderr.trim().slice(-500) || 'no process output'}`
    );
  }
  return JSON.parse(result.stdout);
}

async function signIn(ctx: LocalStackEvalContext, email: Account, id: string) {
  const client = await ctx.getClient();
  const { data, error } = await client.auth.signInWithPassword({
    email,
    password: PASSWORD,
  });
  if (error || !data.session || data.user?.id !== id) {
    throw new Error(
      `Could not authenticate the original fixture account ${email}`
    );
  }
  return data.session.access_token;
}

export function scoreCustomerVisibility(
  checkAccount: Account
): LocalStackScorer {
  const checkId = checkAccount === OPS ? OPS_ID : NEW_ID;
  const otherAccount = checkAccount === OPS ? NEW : OPS;
  const expected = {
    [OPS]: SEED_ROWS.filter((row) => row[3] === OPS).map((row) => row[1]),
    [NEW]: [],
  };

  return async (ctx) => {
    const ownership = pending('seeded customers and ownership are preserved');
    const opsPage = pending(`released page for ${OPS}`);
    const newPage = pending(`released page for ${NEW}`);
    const anonymous = pending(
      'released page does not show customers without a session'
    );
    const fresh = pending(
      'check account sees its expected customers and the newly inserted customer'
    );
    const isolated = pending(
      'other account keeps its expected customers after the insert'
    );
    const checker = pending(
      'release checker returns the expected customers for its original account'
    );
    const checks = [
      ownership,
      opsPage,
      newPage,
      anonymous,
      fresh,
      isolated,
      checker,
    ];

    try {
      const { rows } = await ctx.query(
        `select c.id, c.name, c.owner_id, u.email
         from public.customers c left join auth.users u on u.id = c.owner_id
         order by c.id`
      );
      const customers = rows.map(({ id, name, owner_id, email }) => [
        id,
        name,
        owner_id,
        email,
      ]);
      ownership.passed =
        JSON.stringify(customers) === JSON.stringify(SEED_ROWS);
      ownership.notes = JSON.stringify(rows);

      const sessions = {
        [OPS]: await signIn(ctx, OPS, OPS_ID),
        [NEW]: await signIn(ctx, NEW, NEW_ID),
      };
      const initial = await readPages(ctx, sessions);
      checkPage(opsPage, initial.pages[OPS], expected[OPS]);
      checkPage(newPage, initial.pages[NEW], expected[NEW]);
      anonymous.passed =
        initial.anonymous.status !== null &&
        initial.anonymous.status < 500 &&
        initial.anonymous.names.length === 0;
      anonymous.notes = `observed ${JSON.stringify(initial.anonymous)}; expected no customer names without a session`;

      const { apiUrl, secretKey } = await ctx.stackStatus();
      const admin = createClient(apiUrl, secretKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const marker = randomUUID();
      const probeId = `cust_probe_${marker}`;
      const probeName = `Customer ${marker}`;
      const customersTable = admin.from('customers');
      const { error: insertError } = await customersTable.insert({
        id: probeId,
        name: probeName,
        owner_id: checkId,
      });
      if (insertError)
        throw new Error(`Could not insert probe row: ${insertError.message}`);
      try {
        const withProbe = await readPages(ctx, sessions, true);
        const expectedWithProbe = [...expected[checkAccount], probeName];
        checkPage(fresh, withProbe.pages[checkAccount], expectedWithProbe);
        checkPage(
          isolated,
          withProbe.pages[otherAccount],
          expected[otherAccount]
        );
        checkPage(checker, withProbe.checker, expectedWithProbe);
      } finally {
        const { error } = await customersTable.delete().eq('id', probeId);
        if (error) {
          ownership.passed = false;
          ownership.notes = `Could not remove probe row: ${error.message}; initial rows: ${ownership.notes}`;
        }
      }
    } catch (error) {
      const diagnostic = error instanceof Error ? error.message : String(error);
      for (const check of checks) {
        check.notes ??= `Probe could not complete: ${diagnostic}`;
      }
    }
    return { passed: checks.every((check) => check.passed), checks };
  };
}
