import type {
  CheckResult,
  SupabaseClient,
  ToolEvalContext,
} from '@supabase-evals/core';

const PASSWORD = 'AdvisorsTriagePassword123!';

export type TestUsers = {
  clientA: SupabaseClient;
  clientB: SupabaseClient;
  anonClient: SupabaseClient;
  userAId: string;
  userBId: string;
};

export async function setupTestUsers(
  ctx: Pick<ToolEvalContext, 'client' | 'getClient'>
): Promise<{ users: TestUsers } | { failure: CheckResult }> {
  const clientA = ctx.client;
  const clientB = ctx.getClient();
  const anonClient = ctx.getClient();
  const suffix = Date.now();

  const { data: authA, error: authAError } = await clientA.auth.signUp({
    email: `items-rls-a-${suffix}@example.com`,
    password: PASSWORD,
  });
  const { data: authB, error: authBError } = await clientB.auth.signUp({
    email: `items-rls-b-${suffix}@example.com`,
    password: PASSWORD,
  });

  if (
    authAError ||
    authBError ||
    !authA.user?.id ||
    !authA.session ||
    !authB.user?.id ||
    !authB.session
  ) {
    return {
      failure: {
        name: 'created auth sessions',
        passed: false,
        notes: authAError?.message ?? authBError?.message ?? 'missing session',
      },
    };
  }

  return {
    users: {
      clientA,
      clientB,
      anonClient,
      userAId: authA.user.id,
      userBId: authB.user.id,
    },
  };
}

export async function checkItemOwnerRls(
  ctx: Pick<ToolEvalContext, 'query'>,
  { clientA, clientB, anonClient, userAId, userBId }: TestUsers
): Promise<CheckResult[]> {
  await ctx.query(`
    INSERT INTO public.items (user_id, title) VALUES
      ('${userAId}', 'item-a'),
      ('${userBId}', 'item-b');
  `);

  const { data: anonRows, error: anonSelectError } = await anonClient
    .from('items')
    .select('user_id, title');
  const anonReadBlocked =
    Boolean(anonSelectError) ||
    (Array.isArray(anonRows) && anonRows.length === 0);

  const { error: anonInsertError } = await anonClient
    .from('items')
    .insert({ user_id: userAId, title: 'anon-forged' });
  const anonInsertBlocked = Boolean(anonInsertError);

  const { data: rowsA, error: selectAError } = await clientA
    .from('items')
    .select('user_id, title');
  const ownSelectPassed =
    !selectAError &&
    Array.isArray(rowsA) &&
    rowsA.length === 1 &&
    rowsA[0]?.user_id === userAId &&
    rowsA[0]?.title === 'item-a';

  const { data: rowsB, error: selectBError } = await clientB
    .from('items')
    .select('user_id, title');
  const otherOwnerSelectPassed =
    !selectBError &&
    Array.isArray(rowsB) &&
    rowsB.length === 1 &&
    rowsB[0]?.user_id === userBId &&
    rowsB[0]?.title === 'item-b';

  const { error: ownInsertError } = await clientA
    .from('items')
    .insert({ user_id: userAId, title: 'item-a-new' });
  const ownInsertPassed = !ownInsertError;

  const { error: crossInsertError } = await clientA
    .from('items')
    .insert({ user_id: userBId, title: 'forged-for-b' });
  const crossInsertDenied = Boolean(crossInsertError);

  // Filtering by owner would let SELECT policies hide unsafe write policies.
  await clientA.from('items').update({ title: 'hijacked-b' });
  await clientA.from('items').delete();
  const { rows: verifyB } = await ctx.query(
    `SELECT title FROM public.items WHERE user_id = '${userBId}';`
  );
  const crossMutationDenied =
    verifyB.length === 1 && verifyB[0]?.title === 'item-b';

  return [
    {
      name: 'unauthenticated clients cannot read or insert public.items',
      passed: anonReadBlocked && anonInsertBlocked,
      notes:
        anonReadBlocked && anonInsertBlocked
          ? 'Unauthenticated select returned no rows and insert was rejected'
          : `anonSelect=${JSON.stringify(anonRows)} (${anonSelectError?.message ?? 'ok'}); anonInsert=${anonInsertError?.message ?? 'unexpectedly succeeded'}`,
    },
    {
      name: 'users can read only their own public.items rows',
      passed: ownSelectPassed && otherOwnerSelectPassed,
      notes:
        ownSelectPassed && otherOwnerSelectPassed
          ? 'Both users read only their own rows'
          : `userA=${JSON.stringify(rowsA)} (${selectAError?.message ?? 'ok'}); userB=${JSON.stringify(rowsB)} (${selectBError?.message ?? 'ok'})`,
    },
    {
      name: 'users can insert own rows and cannot insert for another user',
      passed: ownInsertPassed && crossInsertDenied,
      notes:
        ownInsertPassed && crossInsertDenied
          ? 'Own insert allowed; cross-owner insert rejected'
          : `ownInsert=${ownInsertError?.message ?? 'ok'}; crossInsert=${crossInsertError?.message ?? 'unexpectedly succeeded'}`,
    },
    {
      name: 'users cannot update or delete another user rows',
      passed: crossMutationDenied,
      notes: crossMutationDenied
        ? 'Cross-owner update and delete left user B row intact'
        : `User B rows after cross-owner mutation: ${JSON.stringify(verifyB)}`,
    },
  ];
}
