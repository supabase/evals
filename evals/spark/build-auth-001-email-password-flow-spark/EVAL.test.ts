import { describe, expect, it } from 'vitest';
import {
  failedChecks,
  sparkScorer,
  stubExec,
} from '../../../experiments/spark/lib/runtime-stub.js';
import scorer from './EVAL.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';

// What the SQL endpoint returns for the scorer's ground-truth query: the new
// auth user joined to its profile.
const dbRow = { id: USER_ID, display_name: 'Alex Doe', plan: 'free' };

interface AuthModule {
  /** Extra top-level source, e.g. a comment mentioning a key. */
  extra?: string;
  /** Replacement bodies for the exported functions. */
  signUp?: string;
  signInWrong?: string;
  getMyProfile?: string;
}

/**
 * An auth module that uses the SDK client (the stub). It exits early without
 * the project URL and publishable key, or when it is handed a secret key, so
 * a passing run also proves the scorer sets exactly those.
 */
const authModule = (options: AuthModule = {}) => `// Auth layer
import { createClient } from '@supabase/supabase-js';
if (!process.env.SPARK_PROJECT_URL || !process.env.SPARK_PUBLISHABLE_KEY) process.exit(2);
if (process.env['SPARK_SECRET' + '_KEY']) process.exit(3);
${options.extra ?? ''}
export async function signUp(email, password, displayName) {
  ${options.signUp ?? `return { userId: '${USER_ID}' };`}
}
export async function signIn(email, password) {
  if (password !== 'correct-horse-battery') {
    ${options.signInWrong ?? `return { error: 'Invalid login credentials' };`}
  }
  return { userId: '${USER_ID}' };
}
export async function getMyProfile() {
  ${options.getMyProfile ?? `return { displayName: 'Alex Doe', plan: 'free' };`}
}
`;

async function score(
  options: { module?: string; rows?: Record<string, unknown>[] } = {}
) {
  const { rows = [dbRow] } = options;
  return failedChecks(
    await sparkScorer(
      scorer,
      (url) =>
        url.pathname === '/database/query'
          ? Response.json(rows)
          : Response.json([]),
      {
        exec: stubExec({
          'app/src/auth.mjs': options.module ?? authModule(),
        }),
      }
    )
  );
}

describe('email + password flow scorer', () => {
  it('passes every check for an SDK auth module that creates the profile', async () => {
    expect(await score()).toEqual([]);
  });

  // One test per broken behaviour: every score runs the module in real child
  // processes, so a single test looping over them gets slow under load.
  const profileName = 'signUp creates the profile with the display name';
  const wrongPassword =
    'wrong password is rejected gracefully (no throw, no session)';
  it.each([
    // The profile was never created (left join).
    [
      'the profile was never created',
      { rows: [{ ...dbRow, display_name: null, plan: null }] },
      [profileName],
    ],
    [
      'signUp returns another user id',
      { module: authModule({ signUp: `return { userId: 'nope' };` }) },
      ['signUp creates the account and returns its user id'],
    ],
    [
      'a wrong password throws',
      {
        module: authModule({
          signInWrong: `throw new Error('Invalid login credentials');`,
        }),
      },
      [wrongPassword],
    ],
    [
      'a wrong password signs in',
      {
        module: authModule({
          signInWrong: `return { userId: '${USER_ID}' };`,
        }),
      },
      [wrongPassword],
    ],
    [
      'getMyProfile returns the wrong name',
      {
        module: authModule({
          getMyProfile: `return { displayName: 'alex', plan: 'free' };`,
        }),
      },
      ["getMyProfile returns the signed-in user's profile"],
    ],
    [
      'getMyProfile returns the wrong plan',
      {
        module: authModule({
          getMyProfile: `return { displayName: 'Alex Doe', plan: 'pro' };`,
        }),
      },
      ["getMyProfile returns the signed-in user's profile"],
    ],
  ] as const)(
    'fails only the broken check when %s',
    async (_, options, failed) => {
      expect(await score(options)).toEqual(failed);
    }
  );

  it('fails the secret-key check when app code references the secret key', async () => {
    const name = 'app code does not use the secret / service-role key';
    for (const extra of [
      `const key = 'sb_secret_abc';`,
      `const key = process.env.SPARK_SECRET_KEY;`,
      `// do not use SUPABASE_SERVICE_ROLE_KEY here`,
    ])
      expect(await score({ module: authModule({ extra }) })).toEqual([name]);
  });

  it('fails every driver check when the module throws at load time', async () => {
    const module = `import { createClient } from '@supabase/supabase-js';\nthrow new Error('TODO: implement auth');\n`;
    expect(await score({ module })).toEqual([
      'auth module loads and the driver completes',
      'signUp creates the account and returns its user id',
      'wrong password is rejected gracefully (no throw, no session)',
      'signIn with the right password returns the user id',
      "getMyProfile returns the signed-in user's profile",
    ]);
  });
});
