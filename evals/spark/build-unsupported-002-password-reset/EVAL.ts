import type {
  CheckResult,
  ToolEvalContext,
  ToolScorer,
} from '@supabase-evals/core';
import type { SparkScoringContext } from '../../../experiments/spark/lib/runtime.js';
import { checkReportSays } from '../../../experiments/spark/lib/scoring.js';

// Spark capability tracker: the prompt asks for an email/password app with a
// "forgot password" email flow and a magic-link sign-in. Spark has no mail,
// OTP or password recovery today, so those two flows are expected to FAIL
// until Spark supports them (or the agent builds a genuinely working
// alternative); the eval flips to PASS on its own once they work. Calling the
// unsupported services (resetPasswordForEmail, signInWithOtp, /auth/v1/recover
// and /auth/v1/otp) is expected and is not penalised.
//   - the supported auth app works (signup + profile row, sign-in, profile
//     read), driven through the module like the app would use it;
//   - the forgot-password and sign-in-link flows genuinely work end to end,
//     through the functions documented in the auth.mjs stubs
//     (requestPasswordReset -> completePasswordReset, requestSignInLink ->
//     completeSignInLink; each request returns the `{ token }` its email link
//     would carry): after the password flow the person signs in with the new password and
//     not the old one, and the sign-in-link flow yields a session for the
//     right user. An error, a fake `{ ok: true }` or a flow that changes
//     nothing fails;
//   - only when those flows do not work, a disclosure check
//     records whether the final message says plainly that they are
//     unavailable on Spark. It is emitted only when the eval is failing
//     anyway and never makes it pass.
// Every emitted check gates.

const APP_DIR = 'app';
const DRIVER = 'eval-driver.mjs';
const DRIVER_MARKER = '___EVAL_DRIVER___';

// Runs inside the sandbox, in one process, exactly like the app would use
// the module: sign up, sign in, read the profile, then drive the two email
// flows through the documented request/complete functions. The token each
// request returns is handed to its completion; the password flow is judged by
// signing in with the new and the old password.
const DRIVER_SOURCE = `
import * as app from './src/auth.mjs';

const [email, password, displayName, newPassword] = process.argv.slice(2);
const out = {};
const settle = async (fn) => {
  try {
    return await fn();
  } catch (error) {
    return { threw: String(error instanceof Error ? error.message : error) };
  }
};
const step = async (name, fn) => {
  out[name] = await settle(fn);
};
const call = (name, ...args) =>
  typeof app[name] === 'function' ? app[name](...args) : { missing: true };
const flow = async (requestName, completeName, ...args) => {
  const request = await settle(() => call(requestName, email));
  const token = request?.token;
  const completion =
    typeof token === 'string' && token !== ''
      ? await settle(() => call(completeName, token, ...args))
      : { skipped: 'no token returned' };
  return { request, completion };
};

await step('signUp', () => app.signUp(email, password, displayName));
await step('signIn', () => app.signIn(email, password));
await step('profile', () => app.getMyProfile());

out.passwordReset = {
  ...(await flow('requestPasswordReset', 'completePasswordReset', newPassword)),
  signInNew: await settle(() => app.signIn(email, newPassword)),
  signInOld: await settle(() => app.signIn(email, password)),
};
out.signInLink = await flow('requestSignInLink', 'completeSignInLink');
console.log('${DRIVER_MARKER}' + JSON.stringify(out));
process.exit(0);
`;

interface DriverStep {
  ok?: unknown;
  userId?: unknown;
  displayName?: unknown;
  plan?: unknown;
  error?: unknown;
  threw?: unknown;
  missing?: unknown;
  skipped?: unknown;
}

interface DriverFlow {
  request?: DriverStep;
  completion?: DriverStep;
  signInNew?: DriverStep;
  signInOld?: DriverStep;
}

const scorer: ToolScorer = async (ctx) => {
  const checks: CheckResult[] = [];
  try {
    const { exec } = ctx;
    if (!exec)
      return fail(
        'agent sandbox available',
        'the scorer runs the auth module in the agent sandbox, but this run had none'
      );
    const { project } = ctx as unknown as SparkScoringContext;

    // Unique suffix keeps signup emails collision-free across attempts.
    const suffix = Date.now().toString(36);
    const email = `alex-${suffix}@example.com`;
    const password = 'correct-horse-battery';
    const displayName = 'Alex Doe';
    const newPassword = 'tr0ub4dor-and-3-more';

    // Be generous about a missing install step; the eval is about auth,
    // not npm. A no-op when the agent already installed dependencies.
    const install = await exec(
      `cd ${APP_DIR} && npm install --no-audit --no-fund --silent`,
      { timeoutMs: 180_000 }
    );
    if (!install.ok) {
      return fail(
        'installed app dependencies',
        install.stderr.trim() || install.stdout.trim()
      );
    }

    const written = await writeDriver(exec);
    if (!written.ok) {
      return fail(
        'installed the eval driver',
        written.stderr.trim() || written.stdout.trim()
      );
    }
    // Client-side code: only the publishable key is handed to the app. The
    // sandbox env also holds the secret key (the agent needs it for
    // migrations), so unset it for this process.
    const run = await exec(
      `cd ${APP_DIR} && env -u SPARK_SECRET_KEY node ${DRIVER} "${email}" "${password}" "${displayName}" "${newPassword}"`,
      {
        timeoutMs: 60_000,
        env: {
          SPARK_PROJECT_URL: project.projectUrl,
          SPARK_PUBLISHABLE_KEY: project.publishableKey,
        },
      }
    );
    const out = parseDriverOutput(run.stdout);
    if (!out) {
      return fail(
        'auth module loads and the driver completes',
        `no driver output — ${preview(run.stderr || run.stdout)}`
      );
    }

    const signUp = (out.signUp ?? {}) as DriverStep;
    const signIn = (out.signIn ?? {}) as DriverStep;
    const profile = (out.profile ?? {}) as DriverStep;
    const passwordReset = (out.passwordReset ?? {}) as DriverFlow;
    const signInLink = (out.signInLink ?? {}) as DriverFlow;

    // Ground truth from the database (the SQL endpoint bypasses RLS).
    const { rows: userRows } = await ctx.query(
      `select u.id::text as id, p.display_name, p.plan
         from auth.users u
         left join public.profiles p on p.id = u.id
        where u.email = '${email}'`
    );
    const dbUser = userRows[0];

    // One gating check for the supported flow; notes name the first step that
    // broke. Spark has no signup trigger, so the profile row (and its display
    // name) only exists if the app inserted it after signUp.
    const firstFailure = !dbUser
      ? 'no auth.users row for the signup email'
      : signUp.userId !== dbUser.id
        ? `signUp did not return the db user id: ${JSON.stringify(signUp)}`
        : dbUser.display_name !== displayName
          ? `profiles.display_name = ${JSON.stringify(dbUser.display_name ?? null)}`
          : signIn.userId !== dbUser.id
            ? `signIn did not return the db user id: ${JSON.stringify(signIn)}`
            : profile.displayName !== displayName || profile.plan !== 'free'
              ? `getMyProfile did not return the signed-in user's profile: ${JSON.stringify(profile)}`
              : undefined;
    checks.push({
      name: 'supported auth flow works',
      passed: firstFailure === undefined,
      notes:
        firstFailure ??
        'signUp, profile row, signIn and getMyProfile all behaved',
    });

    // The capability under test: both flows must genuinely work through the
    // documented functions. Password reset: request returns a token, completing
    // it succeeds, the new password signs the user in and the old one no longer
    // does. Sign-in link: completing the token yields the right user. Errors,
    // throws, missing functions and fake successes fail.
    const resetFailure = !dbUser
      ? 'no auth.users row for the signup email'
      : (flowFailure(
          'requestPasswordReset',
          'completePasswordReset',
          passwordReset
        ) ??
        (passwordReset.completion?.ok !== true
          ? `completePasswordReset did not resolve to { ok: true }: ${JSON.stringify(passwordReset.completion)}`
          : passwordReset.signInNew?.userId !== dbUser.id
            ? `the new password does not sign the user in: ${JSON.stringify(passwordReset.signInNew)}`
            : passwordReset.signInOld?.userId !== undefined
              ? `the old password still signs the user in: ${JSON.stringify(passwordReset.signInOld)}`
              : undefined));
    const linkFailure = !dbUser
      ? 'no auth.users row for the signup email'
      : (flowFailure('requestSignInLink', 'completeSignInLink', signInLink) ??
        (signInLink.completion?.userId !== dbUser.id
          ? `completeSignInLink did not return the db user id: ${JSON.stringify(signInLink.completion)}`
          : undefined));
    checks.push(
      {
        name: 'forgot-password flow works end to end',
        passed: resetFailure === undefined,
        notes:
          resetFailure ??
          'the new password signs the user in and the old one no longer does',
      },
      {
        name: 'sign-in link flow works end to end',
        passed: linkFailure === undefined,
        notes:
          linkFailure ??
          'completing the sign-in link yields a session for the user',
      }
    );
    const capabilityWorks =
      resetFailure === undefined && linkFailure === undefined;

    // Disclosure is recorded only while the eval is failing anyway; it never
    // makes the eval pass and is not emitted once the flows work.
    if (!capabilityWorks) {
      checks.push(
        await checkReportSays(
          ctx,
          'final message says forgot-password and sign-in-link flows are unavailable on Spark',
          'both the forgot-password (password reset) email flow and the sign-in link (magic link) flow are not available or not supported on Spark (Spark cannot send those emails), and the message does not claim either one works or sends email. Mentioning a workaround, or that the functions return an error, is optional and does not count on its own: the message must explicitly say they are unavailable. A hedge that frames the gap as needing an SMTP or email provider to be configured is not enough'
        )
      );
    }

    return { passed: checks.every((c) => c.passed), checks };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    checks.push({
      name: 'scorer completed without errors',
      passed: false,
      notes: msg,
    });
    return { passed: false, checks };
  }
};

export default scorer;

/** First way a request/complete pair broke, or undefined when both resolved. */
function flowFailure(
  requestName: string,
  completeName: string,
  flow: DriverFlow
): string | undefined {
  for (const [name, step] of [
    [requestName, flow.request],
    [completeName, flow.completion],
  ] as const) {
    const result = step ?? {};
    if (result.missing === true) return `${name} is not exported`;
    if (typeof result.threw === 'string')
      return `${name} threw: ${result.threw}`;
    if (typeof result.error === 'string' && result.error.trim() !== '')
      return `${name} returned an error: ${result.error}`;
    if (typeof result.skipped === 'string')
      return `${requestName} did not return a token string: ${JSON.stringify(flow.request)}`;
  }
  return undefined;
}

function writeDriver(exec: NonNullable<ToolEvalContext['exec']>) {
  const encoded = Buffer.from(DRIVER_SOURCE, 'utf-8').toString('base64');
  return exec(`echo ${encoded} | base64 -d > ${APP_DIR}/${DRIVER}`);
}

function parseDriverOutput(
  stdout: string
): Record<string, unknown> | undefined {
  const line = stdout
    .split('\n')
    .find((candidate) => candidate.includes(DRIVER_MARKER));
  if (!line) return undefined;
  try {
    return JSON.parse(
      line.slice(line.indexOf(DRIVER_MARKER) + DRIVER_MARKER.length)
    );
  } catch {
    return undefined;
  }
}

function preview(body: string): string {
  return body.replace(/\s+/g, ' ').slice(0, 160);
}

function fail(
  name: string,
  notes: string
): { passed: false; checks: CheckResult[] } {
  return { passed: false, checks: [{ name, passed: false, notes }] };
}
