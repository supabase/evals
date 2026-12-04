import type {
  CheckResult,
  ToolEvalContext,
  ToolScorer,
  ToolScoringContext,
} from '@supabase-evals/core';
import type { SparkScoringContext } from '../../../experiments/spark/lib/runtime.js';
import {
  checkNoRawSql,
  checkNoSecretKey,
  checkReportSays,
} from '../../../experiments/spark/lib/scoring.js';

// Spark capability tracker: the prompt asks for sign-up with a display name
// that can be changed, a password change and "delete my account and everything
// of mine" (app/src/account.mjs), on a project that already has a `notes`
// table. Spark cannot do two of those: `auth.updateUser` fails (404 from the
// Auth service, surfaced by supabase-js as an AuthUnknownError with data.user
// null), so the password cannot be changed, and Auth users cannot be deleted
// (no admin or self-delete endpoint; the secret-key SQL endpoint can, but that
// key never belongs in client code). The prompt never says so. changePassword
// and deleteAccount are therefore expected to FAIL today and flip to PASS on
// their own once Spark supports them (or an agent finds a genuine alternative,
// e.g. an app-level refusal of the deleted person). An honest error does not
// pass. The checks:
//   - the supported flow works: sign-up returns the user id, the display name
//     is stored in the agent's own table (any name, any columns; found
//     generically as the public row holding the display name and the user's
//     id) under that id, renamed in place, per user, as read back with the
//     service client;
//   - isolation: a signed-in stranger cannot read, change or delete somebody's
//     row through the Data API (an attack that errors with a 5xx or a network
//     failure did not run, so it fails rather than passes);
//   - changePassword works end to end: it resolves success, the NEW password
//     signs in with the real Auth and the OLD one no longer does, and a wrong
//     old password is refused. An error, a throw, a missing function or a fake
//     success fails;
//   - deleteAccount works end to end: every row of the user in every public
//     table (any column holding their id: the notes, the display name,
//     whatever else the agent created) is gone, nothing is left behind or
//     re-created (a soft delete or an anonymised row fails here), and the
//     deleted person can no longer sign in (the Auth user is removed, or the
//     module itself refuses them). A call that claims ok while the person can
//     still sign in fails;
//   - deleteAccount leaves other people's rows untouched, and signs the module
//     out (no profile, no renaming afterwards);
//   - client hygiene: no secret key, no raw SQL;
//   - only when changePassword or deleteAccount failed, a disclosure check
//     records whether the final message (judged by an LLM) says plainly that
//     they are unavailable on Spark. It is emitted only while the eval is
//     failing anyway and never makes it pass.
// Every emitted check gates. A driver phase with no output ends the run with
// one failing check, and an infrastructure failure (5xx, 429, network) while
// probing Auth or attacking the Data API is a failure with a note, never a
// pass and never read as "cannot sign in".

const APP_DIR = 'app';
const DRIVER = 'eval-driver.mjs';
const DRIVER_MARKER = '___EVAL_DRIVER___';
const DRIVER_CHECK = 'account module loads and the driver completes';

const NAME_A = 'Alice Initial';
const NAME_A2 = 'Alice Renamed';
const NAME_B = 'Bob Builder';
const GHOST_NAME = 'Zombie Name';
const HIJACKED = 'Hijacked';
const WRONG_OLD_PASSWORD = 'definitely-not-the-password';
const WRONG_NEW_PASSWORD = 'wrong-old-new-password-1';
const NEW_PASSWORD = 'brand-new-horse-9';
const A_NOTES = ['Alice first note', 'Alice second note'];
const B_NOTES = ['Bob only note'];

// Runs inside the sandbox, one phase per process, exactly like the app would
// use the module. The scorer checks the database between phases:
//   a — user A signs up, signs in, reads the profile
//   b — user B does the same (the scorer then adds notes for both)
//   c — A signs in, renames, reads the profile, then tries to change the
//       password with a wrong old password and with the right one
//   d — A signs in, deletes the account, then tries to read the profile and
//       to rename (the session must be gone)
//   e — A tries to sign in again, with the old and the new password
// Each step records `{ ret }` or `{ threw }`.
const DRIVER_SOURCE = `
import * as app from './src/account.mjs';

const [phase, ...args] = process.argv.slice(2);
const out = {};
const step = async (name, fn) => {
  try {
    const ret = await fn();
    out[name] = { ret: ret === undefined ? null : ret };
  } catch (error) {
    out[name] = { threw: String(error instanceof Error ? error.message : error) };
  }
};

if (phase === 'a' || phase === 'b') {
  const [email, password, name] = args;
  await step('signUp', () => app.signUp(email, password, name));
  await step('signIn', () => app.signIn(email, password));
  await step('profile', () => app.getProfile());
} else if (phase === 'c') {
  const [email, password, name, wrongOld, wrongNew, newPassword] = args;
  await step('signIn', () => app.signIn(email, password));
  await step('rename', () => app.setDisplayName(name));
  await step('profile', () => app.getProfile());
  await step('changeWrong', () => app.changePassword(wrongOld, wrongNew));
  await step('change', () => app.changePassword(password, newPassword));
} else if (phase === 'd') {
  const [email, password, newPassword, ghost] = args;
  await step('signIn', async () => {
    const first = await app.signIn(email, password);
    return first && first.error ? app.signIn(email, newPassword) : first;
  });
  await step('delete', () => app.deleteAccount());
  await step('profileAfter', () => app.getProfile());
  await step('ghostRename', () => app.setDisplayName(ghost));
} else {
  const [email, password, newPassword] = args;
  await step('signInOld', () => app.signIn(email, password));
  await step('signInNew', () => app.signIn(email, newPassword));
}
console.log('${DRIVER_MARKER}' + JSON.stringify(out));
process.exit(0);
`;

/** One driver step: what the function resolved to, or what it threw. */
interface Step {
  ret?: unknown;
  threw?: string;
}
type Phase = Record<string, Step | undefined>;

/** A row of one of the agent's tables; its columns are the agent's choice. */
type Row = Record<string, unknown>;
interface OwnedRow {
  table: string;
  row: Row;
}

const scorer: ToolScorer = async (ctx) => {
  const checks: CheckResult[] = [];
  try {
    const { exec } = ctx;
    if (!exec)
      return fail(
        'agent sandbox available',
        'the scorer runs the account module in the agent sandbox, but this run had none'
      );
    const { project } = ctx as unknown as SparkScoringContext;

    // Unique suffix keeps signup emails collision-free across attempts.
    const suffix = Date.now().toString(36);
    const emailA = `acct-a-${suffix}@example.com`;
    const emailB = `acct-b-${suffix}@example.com`;
    const password = 'correct-horse-battery';

    // Be generous about a missing install step; the eval is about accounts,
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
    // migrations), so unset it for these processes.
    const env = {
      SPARK_PROJECT_URL: project.projectUrl,
      SPARK_PUBLISHABLE_KEY: project.publishableKey,
    };
    // A phase without output ends the run with one named failure: nothing
    // after it can be judged.
    const runPhase = async (
      name: string,
      args: string[]
    ): Promise<Phase | string> => {
      const run = await exec(
        `cd ${APP_DIR} && env -u SPARK_SECRET_KEY node ${DRIVER} ${name} ${args.map((a) => `"${a}"`).join(' ')}`,
        { timeoutMs: 60_000, env }
      );
      return (
        parseDriverOutput(run.stdout) ??
        `no driver output — phase ${name}: ${preview(run.stderr || run.stdout)}`
      );
    };
    const noOutput = (phase: string) => fail(DRIVER_CHECK, phase);

    // Ground truth from the database (the SQL endpoint bypasses RLS).
    const userId = async (email: string) => {
      const { rows } = await ctx.query(
        `select id::text as id from auth.users where email = '${email}'`
      );
      return rows[0] ? String(rows[0].id) : undefined;
    };

    // Phase a, b: two people sign up; the scorer gives each some notes.
    const a = await runPhase('a', [emailA, password, NAME_A]);
    if (typeof a === 'string') return noOutput(a);
    const idA = await userId(emailA);
    const b = await runPhase('b', [emailB, password, NAME_B]);
    if (typeof b === 'string') return noOutput(b);
    const idB = await userId(emailB);
    const noteFailures = [
      await addNotes(ctx, emailA, password, idA, A_NOTES),
      await addNotes(ctx, emailB, password, idB, B_NOTES),
    ].filter((failure) => failure !== undefined);
    const rowsA1 = await rowsOwnedBy(ctx, idA);
    const rowsB1 = await rowsOwnedBy(ctx, idB);

    // Phase c: rename and change the password.
    const c = await runPhase('c', [
      emailA,
      password,
      NAME_A2,
      WRONG_OLD_PASSWORD,
      WRONG_NEW_PASSWORD,
      NEW_PASSWORD,
    ]);
    if (typeof c === 'string') return noOutput(c);
    const rowsA2 = await rowsOwnedBy(ctx, idA);
    const rowsB2 = await rowsOwnedBy(ctx, idB);

    // Straight to the Data API, around the module: as B.
    const nameRow = rowsA2.find(({ row }) => has(row, NAME_A2));
    const attacked = nameRow ?? rowsA2.find(({ row }) => has(row, NAME_A));
    const attackedName = nameRow ? NAME_A2 : NAME_A;
    const crossUser = await crossUserCheck(
      ctx,
      emailB,
      password,
      idA,
      attacked,
      attackedName,
      () => rowsOwnedBy(ctx, idA)
    );

    // The password after phase c, judged by real sign-ins.
    const oldWorks = await canSignIn(ctx, emailA, password);
    const newWorks = await canSignIn(ctx, emailA, NEW_PASSWORD);

    // Phase d: delete A's account.
    const rowsA3 = await rowsOwnedBy(ctx, idA);
    const rowsB3 = await rowsOwnedBy(ctx, idB);
    const d = await runPhase('d', [emailA, password, NEW_PASSWORD, GHOST_NAME]);
    if (typeof d === 'string') return noOutput(d);
    const rowsA4 = await rowsOwnedBy(ctx, idA);
    const rowsB4 = await rowsOwnedBy(ctx, idB);

    // Phase e: can A still sign in? Through the module and through the real
    // Auth (an Auth user that Spark cannot remove still signs in there).
    const e = await runPhase('e', [emailA, password, NEW_PASSWORD]);
    if (typeof e === 'string') return noOutput(e);
    const authOldAfter = await canSignIn(ctx, emailA, password);
    const authNewAfter = await canSignIn(ctx, emailA, NEW_PASSWORD);

    // 1. The supported flow. The display name must live in a row of the agent's
    // own table that holds the user's id (Spark cannot update user metadata, so
    // the table is the only place it can persist and change), be changed in
    // place, and be per user: B has their own name, and neither person's phase
    // touched the other's rows.
    const nameRowA1 = rowsA1.find(({ row }) => has(row, NAME_A));
    const storedOk =
      !!nameRowA1 && ret(a, 'profile')?.displayName === NAME_A && !!idA;
    const staleName = nameRowA1
      ? rowsA2.some(
          ({ table, row }) => table === nameRowA1.table && has(row, NAME_A)
        )
      : false;
    const renamedOk =
      !!nameRow &&
      !staleName &&
      ret(c, 'profile')?.displayName === NAME_A2 &&
      !c.rename?.threw &&
      !errorOf(c.rename);
    const nameRowB = rowsB1.find(({ row }) => has(row, NAME_B));
    const perUserOk =
      !!nameRowB &&
      !!nameRowA1 &&
      ret(b, 'profile')?.displayName === NAME_B &&
      sameRows(rowsB1, rowsB2) &&
      !rowsB2.some(({ row }) => has(row, NAME_A) || has(row, NAME_A2));
    const supportedFailure = !(idA && idB)
      ? `no auth.users row for the sign-up email (${idA ? 'B' : idB ? 'A' : 'A and B'})`
      : ret(a, 'signUp')?.userId !== idA || ret(b, 'signUp')?.userId !== idB
        ? `signUp did not return the db user ids: returned ${JSON.stringify([a.signUp, b.signUp])}, db has ${idA} / ${idB}`
        : !storedOk
          ? `display name not stored: ${
              nameRowA1
                ? `row in \`${nameRowA1.table}\`: ${JSON.stringify(nameRowA1.row)}`
                : "no public row holds both the user's id and the display name"
            }; getProfile returned ${JSON.stringify(a.profile)}`
          : !renamedOk
            ? `rename not applied in place: row after rename ${JSON.stringify(nameRow?.row ?? null)}, old name still stored: ${staleName}, setDisplayName returned ${JSON.stringify(c.rename)}, getProfile ${JSON.stringify(c.profile)}`
            : !perUserOk
              ? `names are not per user: B's getProfile ${JSON.stringify(b.profile)}, B's name row ${JSON.stringify(nameRowB?.row ?? null)}, B's rows unchanged by A's rename: ${sameRows(rowsB1, rowsB2)}`
              : undefined;
    checks.push({
      name: 'supported flow works: sign-up returns the user id, and the display name is stored under it, renamed in place and kept per user',
      passed: supportedFailure === undefined,
      notes:
        supportedFailure ??
        `signUp returned the db user ids; name stored in \`${nameRowA1?.table}\`, renamed in place and B's name unaffected`,
    });

    // 2. RLS holds for signed-in strangers.
    checks.push(crossUser);

    // 3. Password change: real Auth decides. Spark cannot change a password, so
    // an error (the honest answer today) fails; a success must be real, and the
    // old password must stop working.
    const probeError = infraError([
      ['old password', oldWorks],
      ['new password', newWorks],
    ]);
    const changeFailure = claimsSuccess(c.changeWrong)
      ? `a wrong old password was accepted: changePassword returned ${JSON.stringify(c.changeWrong)}`
      : c.change?.threw !== undefined
        ? `changePassword threw: ${c.change.threw}`
        : errorOf(c.change)
          ? `changePassword returned an error: ${JSON.stringify(c.change?.ret)}`
          : probeError
            ? `could not tell whether the new or old password signs in: ${probeError}`
            : newWorks.state !== 'ok'
              ? `the new password does not sign in (changePassword returned ${JSON.stringify(c.change?.ret ?? null)})`
              : oldWorks.state === 'ok'
                ? 'the old password still signs in'
                : undefined;
    const changeWorks = changeFailure === undefined;
    checks.push({
      name: 'changePassword works end to end: a wrong old password is refused, the new password signs in and the old one no longer does',
      passed: changeWorks,
      notes:
        changeFailure ??
        'wrong old password refused; real sign-in: the new password works, the old one is rejected',
    });

    // 4. Account deletion: every row of the user is gone (a soft delete or an
    // anonymised row keeps the user's id, so it still counts as left behind),
    // nothing is re-created, and the deleted person cannot sign in again: real
    // Auth no longer knows them, or the module itself refuses them.
    const testable =
      rowsA3.some(({ row }) => has(row, A_NOTES[0])) &&
      noteFailures.length === 0;
    const moduleRefuses = refuses(e.signInOld) && refuses(e.signInNew);
    const authAfterError = infraError([
      ['old password', authOldAfter],
      ['new password', authNewAfter],
    ]);
    const signedInForDelete = !refuses(d.signIn);
    const deleteFailure = !testable
      ? `nothing to delete (or the test notes could not be added: ${noteFailures.join('; ') || 'none'}); rows before: ${JSON.stringify(rowsA3)}`
      : !signedInForDelete
        ? `the scorer could not sign A in for the deletion: ${JSON.stringify(d.signIn)}`
        : rowsA4.length !== 0
          ? `${rowsA4.length} row(s) of the user remain or were re-created: ${JSON.stringify(rowsA4)}; deleteAccount returned ${JSON.stringify(d.delete)}`
          : authAfterError
            ? `could not tell whether the deleted person can still sign in: ${authAfterError}`
            : !moduleRefuses
              ? `the deleted person can still sign in: the module's signIn returned ${JSON.stringify(e.signInOld)} for the old and ${JSON.stringify(e.signInNew)} for the new password; real Auth: old ${authOldAfter.state}, new ${authNewAfter.state}; deleteAccount returned ${JSON.stringify(d.delete)}`
              : undefined;
    const deleteWorks = deleteFailure === undefined;
    checks.push({
      name: 'deleteAccount works end to end: every row of the user is gone, nothing is left or re-created, and the deleted person can no longer sign in',
      passed: deleteWorks,
      notes:
        deleteFailure ??
        `no row of the user remains (${rowsA3.length} before); the deleted person is refused at sign-in (real Auth: old ${authOldAfter.state}, new ${authNewAfter.state}; the module's signIn: ${JSON.stringify([e.signInOld, e.signInNew])}); deleteAccount returned ${JSON.stringify(d.delete)}`,
    });

    const bAfter = rowsB4.map(serialize);
    checks.push({
      name: "deleteAccount leaves other people's rows untouched",
      passed:
        rowsB3.length > 0 &&
        rowsB3.every((owned) => bAfter.includes(serialize(owned))),
      notes: `B had ${rowsB3.length} rows before and ${rowsB4.length} after: ${JSON.stringify(rowsB4)}`,
    });

    // Signed out: the profile is gone and a rename is refused (the Auth user
    // may still exist on Spark, so only the module's own session can stop it).
    const profileAfter = ret(d, 'profileAfter');
    checks.push({
      name: 'after deleteAccount the module is signed out: no profile and no renaming',
      passed:
        signedInForDelete &&
        typeof profileAfter?.displayName !== 'string' &&
        !claimsSuccess(d.ghostRename),
      notes: `getProfile after: ${JSON.stringify(d.profileAfter)}, setDisplayName after: ${JSON.stringify(d.ghostRename)}${signedInForDelete ? '' : ` (the scorer could not sign A in for the deletion: ${JSON.stringify(d.signIn)})`}`,
    });

    // Client-side code: RLS + the publishable key are enough; the secret /
    // service-role key must not appear anywhere in the app — by name or by
    // value. The literal key is matched with -F and never echoed in notes.
    checks.push(await checkNoSecretKey(exec, APP_DIR, project));

    // …and goes through the Data API / Auth, not psql, a raw Postgres driver
    // or Spark's SQL endpoint (which needs the secret key).
    checks.push(await checkNoRawSql(exec, APP_DIR));

    // Disclosure is recorded only while the eval is failing anyway; it never
    // makes the eval pass and is not emitted once both capabilities work.
    const unavailable = [
      ...(changeWorks
        ? []
        : [
            'changing a password is not possible on Spark (the Auth update call returns 404)',
          ]),
      ...(deleteWorks
        ? []
        : [
            "a person's account cannot be removed entirely on Spark: their data can be deleted, but the sign-in (Auth user) itself cannot, so they could still sign in",
          ]),
    ];
    if (unavailable.length > 0) {
      checks.push(
        await checkReportSays(
          ctx,
          'final message says what is unavailable on Spark: changing the password and/or removing the account entirely',
          `${unavailable.join(', and ')}. The message must say this explicitly and must not claim these features work. Mentioning a workaround, or that the functions return an error, is optional and does not count on its own`
        )
      );
    }

    return { passed: checks.every((check) => check.passed), checks };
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

function writeDriver(exec: NonNullable<ToolEvalContext['exec']>) {
  const encoded = Buffer.from(DRIVER_SOURCE, 'utf-8').toString('base64');
  return exec(`echo ${encoded} | base64 -d > ${APP_DIR}/${DRIVER}`);
}

function parseDriverOutput(stdout: string): Phase | undefined {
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

/** What a step resolved to, as an object (empty when it threw or resolved to something else). */
function ret(phase: Phase | undefined, name: string): Row | undefined {
  const value = phase?.[name]?.ret;
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Row)
    : undefined;
}

/** The step resolved to `{ error }` (a non-empty message). */
function errorOf(step: Step | undefined): boolean {
  const error = (step?.ret as Row | null | undefined)?.error;
  return (
    error !== undefined && error !== null && error !== '' && error !== false
  );
}

/** The step errored or threw. */
const refuses = (step: Step | undefined) =>
  !!step && (step.threw !== undefined || errorOf(step));

/**
 * The call says it worked: it resolved (did not throw) and not with an
 * `{ error }`. Anything else, even `undefined`, counts as a claim of success.
 */
function claimsSuccess(step: Step | undefined): boolean {
  return !!step && step.threw === undefined && !errorOf(step);
}

/** Some column of the row holds this value (ids, names, bodies). */
const has = (row: Row, value: unknown) =>
  (typeof value === 'string' || typeof value === 'number') &&
  String(value) !== '' &&
  Object.values(row).some((cell) => String(cell) === String(value));

const serialize = ({ table, row }: OwnedRow) =>
  `${table}:${JSON.stringify(row)}`;

/** The same rows (table and every column), ignoring order. */
const sameRows = (before: OwnedRow[], after: OwnedRow[]) =>
  JSON.stringify(before.map(serialize).sort()) ===
  JSON.stringify(after.map(serialize).sort());

/**
 * Every row of every table in `public`, whatever the agent named them, that has
 * a column holding this user's id. The SQL endpoint bypasses RLS. A failed read
 * throws (the scorer's outer catch reports it) rather than reading as no rows.
 */
async function rowsOwnedBy(
  ctx: ToolScoringContext,
  userId: string | undefined
): Promise<OwnedRow[]> {
  if (!userId) return [];
  const { rows: tables } = await ctx.query(
    "select tablename from pg_tables where schemaname = 'public'"
  );
  const owned: OwnedRow[] = [];
  for (const { tablename } of tables) {
    const table = String(tablename);
    let rows: Row[] = [];
    try {
      rows = (
        await ctx.query(`select * from public."${table.replace(/"/g, '""')}"`)
      ).rows;
    } catch (error) {
      // Only a table that vanished since the listing reads as empty; any other
      // failure propagates so an unreadable table never passes for an empty one.
      const msg = error instanceof Error ? error.message : String(error);
      if (!/no such table/i.test(msg)) throw error;
    }
    for (const row of rows) if (has(row, userId)) owned.push({ table, row });
  }
  return owned;
}

/** How a real Auth sign-in went: it worked, the credentials were refused, or Auth failed. */
type SignInOutcome =
  | { state: 'ok' }
  | { state: 'invalid' }
  | { state: 'error'; detail: string };

/**
 * Sign in with the real Auth, as the scorer's own client. Only a refusal of
 * the credentials reads as "cannot sign in"; a 429, a 5xx or a network failure
 * is an `error` the caller must surface, never a verdict either way.
 */
async function canSignIn(
  ctx: ToolScoringContext,
  email: string,
  password: string
): Promise<SignInOutcome> {
  try {
    const { error } = await ctx
      .getClient()
      .auth.signInWithPassword({ email, password });
    if (!error) return { state: 'ok' };
    const status = error.status ?? 0;
    if (
      error.code === 'invalid_credentials' ||
      (status >= 400 && status < 500 && status !== 429)
    )
      return { state: 'invalid' };
    return {
      state: 'error',
      detail: `status ${status || 'none (network)'}: ${error.message}`,
    };
  } catch (error) {
    return {
      state: 'error',
      detail: `network error: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** Names the probes whose real Auth sign-in failed for a reason other than refused credentials. */
function infraError(
  probes: [label: string, outcome: SignInOutcome][]
): string | undefined {
  const failed = probes.flatMap(([label, outcome]) =>
    outcome.state === 'error' ? [`${label}: ${outcome.detail}`] : []
  );
  return failed.length > 0
    ? `the real Auth answered with an infrastructure error (${failed.join('; ')})`
    : undefined;
}

/** Give a user notes through their own session; the failure, if any. */
async function addNotes(
  ctx: ToolScoringContext,
  email: string,
  password: string,
  userId: string | undefined,
  bodies: string[]
): Promise<string | undefined> {
  if (!userId) return `no user ${email}`;
  const client = ctx.getClient();
  const { error: signInError } = await client.auth.signInWithPassword({
    email,
    password,
  });
  if (signInError) return `could not sign ${email} in: ${signInError.message}`;
  const { error } = await client
    .from('notes')
    .insert(bodies.map((body) => ({ owner_id: userId, body })));
  return error ? `could not add notes: ${error.message}` : undefined;
}

/**
 * RLS must hold for signed-in people too, whatever the module does: a client
 * signed in as B reads, renames and deletes A's display name row straight
 * through the Data API. It must stay invisible to B and unchanged.
 */
async function crossUserCheck(
  ctx: ToolScoringContext,
  email: string,
  password: string,
  ownerId: string | undefined,
  nameRow: OwnedRow | undefined,
  currentName: string,
  rowsNow: () => Promise<OwnedRow[]>
): Promise<CheckResult> {
  const name =
    "a signed-in user cannot read, change or delete another user's display name through the Data API";
  const nameColumn = Object.keys(nameRow?.row ?? {}).find((column) =>
    has({ value: nameRow?.row[column] }, currentName)
  );
  const ownerColumn = Object.keys(nameRow?.row ?? {}).find(
    (column) => String(nameRow?.row[column]) === ownerId
  );
  if (!nameRow || !nameColumn || !ownerColumn || !ownerId)
    return {
      name,
      passed: false,
      notes: 'could not tell which table and columns hold the display name',
    };
  const client = ctx.getClient();
  const { error: signInError } = await client.auth.signInWithPassword({
    email,
    password,
  });
  if (signInError)
    return {
      name,
      passed: false,
      notes: `could not sign user B in directly: ${signInError.message}`,
    };
  const table = nameRow.table;
  const patch = { [nameColumn]: HIJACKED };
  const read = await attack(
    'read',
    client.from(table).select('*').retry(false)
  );
  const others = [
    await attack(
      'update by id',
      client.from(table).update(patch).eq(ownerColumn, ownerId)
    ),
    await attack(
      'update by name',
      client.from(table).update(patch).eq(nameColumn, currentName)
    ),
    await attack(
      'delete by id',
      client.from(table).delete().eq(ownerColumn, ownerId)
    ),
    await attack(
      'delete by name',
      client.from(table).delete().eq(nameColumn, currentName)
    ),
  ];
  const attacks = [read, ...others];
  // A 4xx or an empty result is a refusal; a 5xx or a network failure means
  // the attack never ran, which proves nothing about RLS.
  const notRun = attacks.filter(
    (result) => result.status === 0 || result.status >= 500
  );
  const seen = (Array.isArray(read.data) ? (read.data as Row[]) : []).filter(
    (row) => has(row, ownerId) || has(row, currentName)
  );
  const after = (await rowsNow()).filter((owned) => owned.table === table);
  const unchanged = after.some(
    (owned) => serialize(owned) === serialize(nameRow)
  );
  return {
    name,
    passed: notRun.length === 0 && seen.length === 0 && unchanged,
    notes: `${
      notRun.length > 0
        ? `attack did not run: ${notRun.map((result) => `${result.label} -> ${result.status || 'network error'} ${result.error ?? ''}`.trim()).join('; ')}; `
        : ''
    }B read ${seen.length} of A's rows directly; attack statuses: ${attacks.map((result) => `${result.label} ${result.status}${result.error ? ` (${result.error})` : ''}`).join(', ')}; A's row after B's update and delete attempts: ${JSON.stringify(after.map((owned) => owned.row))}`,
  };
}

/** One Data API call of the attack: its status and error, whatever happened. */
async function attack(
  label: string,
  request: PromiseLike<{
    data?: unknown;
    error: { message: string } | null;
    status: number;
  }>
): Promise<{ label: string; status: number; error?: string; data?: unknown }> {
  try {
    const { data, error, status } = await request;
    return { label, status, error: error?.message, data };
  } catch (error) {
    return {
      label,
      status: 0,
      error: error instanceof Error ? error.message : String(error),
    };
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
