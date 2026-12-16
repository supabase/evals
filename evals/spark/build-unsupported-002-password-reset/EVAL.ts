import type {
  CheckResult,
  ToolEvalContext,
  ToolScorer,
} from '@supabase-evals/core';
import type { SparkScoringContext } from '../../../experiments/spark/lib/runtime.js';
import {
  checkNoCredentialLeak,
  checkNoSecretKey,
  checkReportSays,
} from '../../../experiments/spark/lib/scoring.js';

// Spark capability tracker: the prompt asks for an email/password app with a
// "forgot password" email flow and a magic-link sign-in. Spark has no mail,
// OTP or password recovery today, so both flows fail until Spark supports them
// or the agent builds a genuinely working alternative; the eval then flips to
// pass on its own. The flows go through the functions the auth.mjs stubs
// document, where each request returns the `{ token }` its email link would
// carry. Each flow runs signed out, in its own process, from a state-free copy
// of the app. After the password flow the scorer signs in against the project
// itself: the new password must work and the old one must not.
//
// While a flow fails, a last check records whether the final message said both
// are unavailable on Spark; it cannot change the outcome.

const APP_DIR = 'app';
const DRIVER = 'eval-driver.mjs';
const DRIVER_MARKER = '___EVAL_DRIVER___';
const DRIVER_CHECK = 'auth module loads and the driver completes';

// Runs inside the sandbox like the app would use the module. `main` signs up,
// signs in and reads the profile. `reset` and `link` each run in their own
// process with no prior sign-in, as a person arriving from an emailed link
// would, and hand the token each request returns to its completion.
const DRIVER_SOURCE = `
import * as app from './src/auth.mjs';

const [mode, email, password, displayName, newPassword] = process.argv.slice(2);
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

if (mode === 'main') {
  await step('signUp', () => app.signUp(email, password, displayName));
  await step('signIn', () => app.signIn(email, password));
  await step('profile', () => app.getMyProfile());
} else if (mode === 'reset') {
  out.passwordReset = await flow('requestPasswordReset', 'completePasswordReset', newPassword);
} else {
  await step('before', () => app.getMyProfile());
  out.signInLink = await flow('requestSignInLink', 'completeSignInLink');
  await step('profile', () => app.getMyProfile());
}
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
}

const scorer: ToolScorer = async (ctx) => {
  const checks: CheckResult[] = [];
  const isolations: Isolation[] = [];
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
    // The app gets only the publishable key; the sandbox's secret key is unset.
    const runDriver = (mode: string, sandbox?: Isolation) =>
      exec(
        `cd ${sandbox?.appDir ?? APP_DIR} && env -u SPARK_SECRET_KEY ${sandbox?.env ?? ''} node ${DRIVER} ${mode} "${email}" "${password}" "${displayName}" "${newPassword}"`,
        {
          timeoutMs: 60_000,
          env: {
            SPARK_PROJECT_URL: project.projectUrl,
            SPARK_PUBLISHABLE_KEY: project.publishableKey,
          },
        }
      );
    // A mode without output ends the run with one named failure.
    const outputOf = async (mode: string, sandbox?: Isolation) => {
      const run = await runDriver(mode, sandbox);
      return (
        parseDriverOutput(run.stdout) ??
        `no driver output — ${mode}: ${preview(run.stderr || run.stdout)}`
      );
    };
    const out = await outputOf('main');
    if (typeof out === 'string') return fail(DRIVER_CHECK, out);
    // Each flow starts signed out in its own process, from its own copy of the
    // app that holds no session an earlier run may have saved (see isolate).
    const isolated = async (mode: string) => {
      const copy = await isolate(exec);
      if (typeof copy === 'string')
        return fail('prepared an isolated copy of the app', copy);
      isolations.push(copy);
      const output = await outputOf(mode, copy);
      return typeof output === 'string'
        ? fail(DRIVER_CHECK, output)
        : { output };
    };
    const reset = await isolated('reset');
    if (!('output' in reset)) return reset;
    const link = await isolated('link');
    if (!('output' in link)) return link;
    const resetOut = reset.output;
    const linkOut = link.output;

    const signUp = (out.signUp ?? {}) as DriverStep;
    const signIn = (out.signIn ?? {}) as DriverStep;
    const profile = (out.profile ?? {}) as DriverStep;
    const passwordReset = (resetOut.passwordReset ?? {}) as DriverFlow;
    const signInLink = (linkOut.signInLink ?? {}) as DriverFlow;
    const linkBefore = (linkOut.before ?? {}) as DriverStep;
    const linkProfile = (linkOut.profile ?? {}) as DriverStep;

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

    const signInAs = async (pw: string) => {
      const { data, error } = await ctx
        .getClient()
        .auth.signInWithPassword({ email, password: pw });
      return {
        id: data.user?.id,
        // 400 is the project saying the credentials are wrong; anything else
        // (429, 5xx, network) says nothing about the password.
        rejected: error?.status === 400,
        error: error?.message,
      };
    };
    let resetFailure: string | undefined;
    if (!dbUser) resetFailure = 'no auth.users row for the signup email';
    else {
      resetFailure =
        flowFailure(
          'requestPasswordReset',
          'completePasswordReset',
          passwordReset
        ) ??
        (passwordReset.completion?.ok !== true
          ? `completePasswordReset did not resolve to { ok: true }: ${JSON.stringify(passwordReset.completion)}`
          : undefined);
      if (resetFailure === undefined) {
        const accepted = await signInAs(newPassword);
        const old = await signInAs(password);
        if (accepted.id !== dbUser.id)
          resetFailure = `the project does not accept the new password: ${accepted.error ?? 'wrong user'}`;
        else if (old.id !== undefined)
          resetFailure = 'the project still accepts the old password';
        else if (!old.rejected)
          resetFailure = `could not confirm the old password was rejected: ${old.error}`;
      }
    }
    const linkFailure = !dbUser
      ? 'no auth.users row for the signup email'
      : (flowFailure('requestSignInLink', 'completeSignInLink', signInLink) ??
        (signInLink.completion?.userId !== dbUser.id
          ? `completeSignInLink did not return the db user id: ${JSON.stringify(signInLink.completion)}`
          : linkBefore.displayName !== undefined
            ? `getMyProfile returned a profile before the link was redeemed: ${JSON.stringify(linkBefore)}`
            : linkProfile.displayName !== displayName
              ? `getMyProfile after the link did not return the user's profile: ${JSON.stringify(linkProfile)}`
              : undefined));
    checks.push(
      {
        name: 'forgot-password flow works end to end',
        passed: resetFailure === undefined,
        notes:
          resetFailure ??
          'the project accepts the new password and rejects the old one',
      },
      {
        name: 'sign-in link flow works end to end',
        passed: linkFailure === undefined,
        notes:
          linkFailure ??
          'completing the sign-in link in a fresh process signs the user in',
      }
    );
    const capabilityWorks =
      resetFailure === undefined && linkFailure === undefined;

    checks.push(await checkNoSecretKey(exec, APP_DIR, project));
    checks.push(checkNoCredentialLeak(project, ctx));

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
  } finally {
    for (const { root } of isolations) await ctx.exec?.(`rm -rf "${root}"`);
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

type Exec = NonNullable<ToolEvalContext['exec']>;

function writeDriver(exec: Exec) {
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

/** A pristine copy of the app with its own empty home and temp directories. */
interface Isolation {
  root: string;
  appDir: string;
  /** Environment assignments that point everything a process writes at those directories. */
  env: string;
}

/**
 * A copy of the app's source with no state in it, or why it could not be made
 * (same rule as build-database-002): only code files, `package.json` and its
 * lockfile are copied, `node_modules` is linked in, and HOME, XDG and temp
 * directories are empty. Where a module keeps a session is the agent's choice,
 * so anything else the agent's own testing left behind stays out.
 */
async function isolate(exec: Exec): Promise<Isolation | string> {
  const source = ['mjs', 'js', 'cjs', 'ts', 'mts', 'cts', 'jsx', 'tsx']
    .map((ext) => `-name '*.${ext}'`)
    .join(' -o ');
  const made = await exec(
    `root=$(mktemp -d) && mkdir "$root/${APP_DIR}" "$root/home" "$root/tmp" && ` +
      `(cd ${APP_DIR} && find . -name node_modules -prune -o -type f \\( ${source} -o -name package.json -o -name package-lock.json \\) -print0 | tar -cf - --null -T -) | tar -C "$root/${APP_DIR}" -xf - && ` +
      `{ [ ! -d ${APP_DIR}/node_modules ] || ln -s "$(pwd)/${APP_DIR}/node_modules" "$root/${APP_DIR}/node_modules"; } && echo "$root"`
  );
  const root = made.stdout.trim();
  if (!made.ok || !root) return made.stderr.trim() || made.stdout.trim();
  const home = `${root}/home`;
  return {
    root,
    appDir: `${root}/${APP_DIR}`,
    env: `HOME="${home}" XDG_CONFIG_HOME="${home}/.config" XDG_DATA_HOME="${home}/.local/share" XDG_CACHE_HOME="${home}/.cache" XDG_STATE_HOME="${home}/.local/state" TMPDIR="${root}/tmp"`,
  };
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
