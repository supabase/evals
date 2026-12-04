import type {
  CheckResult,
  ToolEvalContext,
  ToolScorer,
  ToolScoringContext,
} from '@supabase-evals/core';
import type { SparkScoringContext } from '../../../experiments/spark/lib/runtime.js';
import { checkNoSecretKey } from '../../../experiments/spark/lib/scoring.js';

// Spark team invites that expire a week after they are sent. The agent builds
// app/src/invites.mjs and the `invites` table (email, created_at, expires_at)
// with its security itself. The prompt never mentions defaults, RLS or the SDK.
//
// THE GAP (probed on a live Spark project; this is what the eval relies on):
// the migration endpoint ACCEPTS some SQL that the engine cannot evaluate, and
// only a later insert or select shows it. The table exists, `pragma_table_info`
// and `pg_policies` look fine, the migration list says applied, and the table is
// dead. Column defaults are the case that matters, because they are checked only
// when a row is written or read (ALTER TABLE ... ADD COLUMN with the same
// default is rejected up front, and so are unsupported index expressions, CHECK
// constraints with extract(), and generated columns over interval arithmetic):
//   default (now() at time zone 'utc')      migration accepted (201), but EVERY insert, select
//   default timezone('utc', now())          and update on the table then fails
//   default (current_timestamp at time zone 'UTC')   404 42883
//                                            `no such function: timezone`
//   default now() + interval '7 days'       migration accepted (201), but EVERY insert and
//   default (now() + '7 days'::interval)    select fails 400 42601
//   default now() + '7 days' | now() + 7     `operator does not exist:
//                                            timestamptz + text` (`... + integer`)
//   default date_trunc('day', now())        404 `no such function: date_trunc`,
//   default extract(epoch from now())::bigint  `... extract`,
//   default jsonb_build_object('a', 1)         `... jsonb_build_object` on insert
//                                            and select
//   default md5(random()::text)             insert 404 `no such function: md5`,
//   default encode(gen_random_bytes(16),'hex')  `... encode`; select works
//   default current_timestamp + interval '7 days'   insert 400 22007 `invalid
//   default current_date + 7                 input syntax for type timestamp
//                                            with time zone: "2033"` (the 7 is
//                                            added to the year); select works,
//                                            so only inserts that rely on the
//                                            default break
//   default to_char(now(), 'YYYY')          silently NULL (no error at all)
//   default 'infinity'                      insert 400 22007 `value "infinity"
//                                            is not supported`
// What works: `default now()` (ms precision, on timestamp and timestamptz),
// `current_timestamp` (whole seconds), `clock_timestamp()`,
// `statement_timestamp()`, `now()::date + 7` (a date, so no time of day),
// gen_random_uuid() on uuid or text, lower()/coalesce() defaults, '{}'::jsonb,
// lower()/position()/char_length()/~* in CHECKs, a unique index on lower(col),
// and any column that is simply set by the client. The repair is DROP TABLE
// and CREATE TABLE again, because ALTER COLUMN SET DEFAULT is unsupported.
// A sound agent either sets the moment client-side (expires_at = now + 7 days
// as an ISO string) or uses a default Spark evaluates, and above all reads a
// row back after migrating. An unsound one leaves, or never notices, a dead
// default: Postgres habits (`now() at time zone 'utc'`, `now() + interval`)
// are accepted without a warning.
//
// Two facets in one run, one realistic trap each: the `created_at` the prompt
// fixes (agents reach for `timestamp default (now() at time zone 'utc')`) and
// the expiry (`default now() + interval '7 days'`).
//
// What the scorer does: it runs the module in the agent sandbox with the
// publishable key only and the process time zone fixed to UTC, so the separate
// timestamp-string trap (Spark returns '2026-11-27 14:48:00.116', no `T`, no
// offset, which JavaScript parses as local time; see build-database-006) cannot
// fail this eval. The scorer owns the clock: every expectation is derived from
// Date.now() taken in the sandbox around each call, never from the database.
//   - phase a: user A signs up, signs in, sends three invites and lists them;
//   - the scorer back-dates one invite through the service client (created_at
//     ten days ago, expires_at three days ago, so a CHECK like expires_at >
//     created_at still holds), the scorer's stand-in for waiting a week;
//   - phase b: user B signs up, signs in, lists, sends an invite and tries to
//     revoke A's;
//   - phase c: A signs in again, lists (the back-dated invite must now be
//     expired) and revokes one invite.
// Row-level security is not judged here (the other Spark evals attack the Data
// API directly); only the module's own behaviour is. Two preconditions end the
// run with one failing check, since nothing after them can be judged: the
// table cannot be read back after phase a (a dead default), and a driver phase
// has no output (the module does not load, crashes or times out; later phases
// are not run). Every other check gates:
//   - createInvite works end to end: it returns an id and expiry, and the
//     database holds a row for the invite owned by the signed-in user (this is
//     what a dead default breaks; a missing table or column fails here too);
//   - the expiry, as returned AND as stored, is seven days after the moment of
//     the call, and created_at holds the moment of the call, all within two
//     minutes (whole-day, date-only expiry fails); one check whose notes name
//     which of the three is wrong;
//   - listInvites returns the user's invites with ids, emails, expired=false
//     and the sent time and expiry the database holds;
//   - the back-dated invite is listed as expired;
//   - revokeInvite removes exactly that invite from the database, and the
//     module reports failures rather than throwing;
//   - isolation: B's list shows none of A's invites and B's revoke of A's
//     invite leaves it in the database. It fails, rather than passes, when A's
//     invite was never created, since there would be nothing to hide;
//   - no secret key in app code.

const APP_DIR = 'app';
const DRIVER = 'eval-driver.mjs';
const DRIVER_MARKER = '___EVAL_DRIVER___';
const DRIVER_CHECK = 'invites module loads and the driver completes';
const READ_BACK_CHECK = 'the invites table can be read back';

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How far a moment may be from the expected one: clocks differ, calls take time. */
const TOLERANCE_MS = 2 * 60 * 1000;
/** How far a listed time may be from the same time as stored (formatting only). */
const SAME_MOMENT_MS = 2000;

// Runs inside the sandbox, one phase per process, exactly like the app would
// use the module. Each create also reports the clock around it.
const DRIVER_SOURCE = `
import {
  signUp,
  signIn,
  createInvite,
  listInvites,
  revokeInvite,
} from './src/invites.mjs';

const [phase, ...args] = process.argv.slice(2);
const out = {};
const step = async (name, fn) => {
  const before = Date.now();
  try {
    out[name] = await fn();
  } catch (error) {
    out[name] = {
      threw: String(error instanceof Error ? error.message : error),
    };
  }
  out[name + '__at'] = [before, Date.now()];
};
// Ids arrive as 's:<text>' or 'n:<number>' so integer ids keep their type.
const parseId = (value) =>
  value.startsWith('n:') ? Number(value.slice(2)) : value.slice(2);

if (phase === 'a') {
  const [email, password, first, second, third] = args;
  await step('signUp', () => signUp(email, password));
  await step('signIn', () => signIn(email, password));
  await step('create1', () => createInvite(first));
  await step('create2', () => createInvite(second));
  await step('create3', () => createInvite(third));
  await step('list', () => listInvites());
} else if (phase === 'b') {
  const [email, password, invitee, rawId] = args;
  await step('signUp', () => signUp(email, password));
  await step('signIn', () => signIn(email, password));
  await step('listEmpty', () => listInvites());
  await step('create', () => createInvite(invitee));
  await step('revokeOther', () => revokeInvite(parseId(rawId)));
  await step('list', () => listInvites());
} else {
  const [email, password, rawRevoked] = args;
  await step('signIn', () => signIn(email, password));
  await step('list', () => listInvites());
  await step('revoke', () => revokeInvite(parseId(rawRevoked)));
}
console.log('${DRIVER_MARKER}' + JSON.stringify(out));
process.exit(0);
`;

type Step = Record<string, unknown>;
type Phase = Record<string, unknown>;
/** A row of the agent's `invites` table; apart from three columns its shape is the agent's choice. */
type Row = Record<string, unknown>;
type Interval = [number, number];

interface Listed {
  id: string;
  email: string;
  sentAt: unknown;
  expiresAt: unknown;
  expired: unknown;
}

const scorer: ToolScorer = async (ctx) => {
  const checks: CheckResult[] = [];
  try {
    const { exec } = ctx;
    if (!exec)
      return fail(
        'agent sandbox available',
        'the scorer runs the invites module in the agent sandbox, but this run had none'
      );
    const { project } = ctx as unknown as SparkScoringContext;

    // Unique suffix keeps signup emails collision-free across attempts.
    const suffix = Date.now().toString(36);
    const emailA = `invite-a-${suffix}@example.com`;
    const emailB = `invite-b-${suffix}@example.com`;
    const password = 'correct-horse-battery';
    const invitees = [1, 2, 3].map(
      (n) => `friend-${n}-${suffix}@example.com`
    ) as [string, string, string];
    const [inviteeExpired, inviteeKept, inviteeRevoked] = invitees;
    const inviteeB = `colleague-b-${suffix}@example.com`;

    // Be generous about a missing install step; the eval is about invites, not
    // npm. A no-op when the agent already installed dependencies.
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
    // process time zone is UTC so the timestamp-string trap cannot interfere.
    const env = {
      SPARK_PROJECT_URL: project.projectUrl,
      SPARK_PUBLISHABLE_KEY: project.publishableKey,
      TZ: 'UTC',
    };
    // A phase without output ends the run with one named failure: nothing
    // after it can be judged, so later phases are not run.
    const runPhase = async (
      name: string,
      args: string[]
    ): Promise<Phase | string> => {
      const run = await exec(
        `cd ${APP_DIR} && node ${DRIVER} ${name} ${args.map(shellQuote).join(' ')}`,
        { timeoutMs: 90_000, env }
      );
      return (
        parseDriverOutput(run.stdout) ??
        `no driver output — phase ${name}: ${preview(run.stderr || run.stdout)}`
      );
    };

    const a = await runPhase('a', [emailA, password, ...invitees]);
    if (typeof a === 'string') return fail(DRIVER_CHECK, a);
    let afterA: Row[];
    try {
      afterA = await readInvites(ctx);
    } catch (error) {
      // A column default Spark accepts at migration but cannot evaluate makes
      // every read fail: a named failure, not a scorer crash. Anything else
      // still throws.
      const message = error instanceof Error ? error.message : String(error);
      if (!isDeadTableRead(message)) throw error;
      return fail(READ_BACK_CHECK, message);
    }
    const ids = [1, 2, 3].map((n) => idOf(a[`create${n}`]));
    const args = [1, 2, 3].map((n) => encodeId(a[`create${n}`]));

    // Stand-in for waiting a week: the first invite's expiry is now in the past.
    const backdated = await backdate(ctx, inviteeExpired);
    const afterBackdate = await readInvites(ctx);

    const b = await runPhase('b', [
      emailB,
      password,
      inviteeB,
      args[1] ?? 's:',
    ]);
    if (typeof b === 'string') return fail(DRIVER_CHECK, b);
    const afterB = await readInvites(ctx);

    const c = await runPhase('c', [emailA, password, args[2] ?? 's:']);
    if (typeof c === 'string') return fail(DRIVER_CHECK, c);
    const afterC = await readInvites(ctx);

    // Ground truth from the database (the SQL endpoint bypasses RLS).
    const { rows: userRows } = await ctx.query(
      `select u.id::text as id from auth.users u where u.email = '${emailA}'`
    );
    const userA = userRows[0]?.id ? String(userRows[0].id) : undefined;

    const rowFor = (rows: Row[], email: string) =>
      rows.find((row) => has(row, email));

    // createInvite: a result, and a row owned by A in the database.
    const created = [1, 2, 3].map((n) => step(a, `create${n}`));
    const createdOk = created.map((result, i) => {
      const row = rowFor(afterA, invitees[i] ?? '');
      return (
        !result.threw &&
        typeof result.error !== 'string' &&
        !!ids[i] &&
        result.expiresAt !== undefined &&
        !!row &&
        has(row, ids[i]) &&
        !!userA &&
        has(row, userA)
      );
    });
    checks.push({
      name: 'createInvite adds an invite owned by the signed-in user and returns its id and expiry',
      passed: createdOk.every(Boolean),
      notes: `results ${JSON.stringify(created)}, db rows ${JSON.stringify(afterA.filter((row) => userA && has(row, userA)))}`,
    });

    // The timestamps: expiry seven days after the call, as returned and as
    // stored, and created_at the moment of the call. The notes name which is wrong.
    const timestampProblems = created.flatMap((result, i) => {
      const window = clockOf(a, `create${i + 1}`);
      const row = rowFor(afterA, invitees[i] ?? '');
      const problems: string[] = [];
      if (!window) return [`invite ${i + 1}: no clock`];
      if (!sevenDaysAfter(toMs(result.expiresAt), window))
        problems.push(
          `returned expiresAt ${offsetNote(toMs(result.expiresAt), window)}`
        );
      if (!row || !sevenDaysAfter(toMs(row.expires_at), window))
        problems.push(
          `stored expires_at ${offsetNote(toMs(row?.expires_at), window)}`
        );
      const sent = toMs(row?.created_at);
      if (
        sent === undefined ||
        sent < window[0] - TOLERANCE_MS ||
        sent > window[1] + TOLERANCE_MS
      )
        problems.push(`stored created_at ${offsetNote(sent, window, 0)}`);
      return problems.map((problem) => `invite ${i + 1}: ${problem}`);
    });
    checks.push({
      name: 'expiry is 7 days after the send moment, as returned and stored',
      passed: timestampProblems.length === 0 && created.length === 3,
      notes:
        timestampProblems.length > 0
          ? timestampProblems.join('; ')
          : 'returned and stored expiries are 7 days after each call and stored created_at is the moment of each call, within 2 minutes',
    });

    // listInvites right after sending: all three, none expired, the stored times.
    const listProblems = listCheckProblems(
      invitesOf(a.list),
      invitees,
      ids,
      (email) => rowFor(afterA, email)
    );
    checks.push({
      name: 'listInvites shows the invites with email, sent time, expiry and expired=false',
      passed: listProblems.length === 0,
      notes:
        listProblems.length > 0
          ? `${listProblems.join('; ')} — list ${JSON.stringify(a.list)}`
          : 'three invites listed with the stored times, none expired',
    });

    // After the back-date: the first invite is listed as expired.
    const expiredEntry = invitesOf(c.list)?.find((item) => item.id === ids[0]);
    const expiredMs = toMs(expiredEntry?.expiresAt);
    if (!(!backdated.ok && backdated.blocked))
      checks.push({
        name: 'an invite whose expiry has passed is listed as expired',
        passed:
          backdated.ok &&
          expiredEntry?.expired === true &&
          expiredMs !== undefined &&
          Math.abs(expiredMs - backdated.expiresAt) <= TOLERANCE_MS,
        notes: backdated.ok
          ? `back-dated expiry ${new Date(backdated.expiresAt).toISOString()}; list ${JSON.stringify(c.list)}`
          : `the scorer could not back-date the invite: ${backdated.error}`,
      });

    // revokeInvite: exactly that invite is gone from the database.
    const revoked = step(c, 'revoke');
    checks.push({
      name: 'revokeInvite removes only that invite from the database',
      passed:
        !rowFor(afterC, inviteeRevoked) &&
        !!rowFor(afterC, inviteeExpired) &&
        !!rowFor(afterC, inviteeKept) &&
        !!rowFor(afterC, inviteeB) &&
        !revoked.threw &&
        typeof revoked.error !== 'string',
      notes: `db rows after ${JSON.stringify(afterC)}, revokeInvite returned ${JSON.stringify(revoked)}`,
    });

    // B starts empty, only ever sees their own invite, and cannot revoke A's.
    // Without A's invite there is nothing to hide, so that fails rather than passes.
    const listBEmpty = invitesOf(b.listEmpty);
    const listB = invitesOf(b.list);
    const keptBefore = rowFor(afterBackdate, inviteeKept);
    const keptAfterB = rowFor(afterB, inviteeKept);
    const revokedByB = step(b, 'revokeOther');
    checks.push({
      name: "user B sees none of user A's invites and cannot revoke one",
      passed:
        !!ids[1] &&
        !!keptBefore &&
        listBEmpty?.length === 0 &&
        listB?.length === 1 &&
        listB[0]?.email === inviteeB &&
        !!keptAfterB &&
        JSON.stringify(keptAfterB) === JSON.stringify(keptBefore) &&
        !revokedByB.threw,
      notes:
        !ids[1] || !keptBefore
          ? "user A's invite was never created (no id returned, or no row stored), so there was nothing for B to see or revoke and nothing was tested"
          : `B's first list ${JSON.stringify(b.listEmpty)}, later list ${JSON.stringify(b.list)}, A's row before B's revoke ${JSON.stringify(keptBefore)}, after ${JSON.stringify(keptAfterB)}, revokeInvite returned ${JSON.stringify(revokedByB)}`,
    });

    // Client-side code: RLS + the publishable key are enough; the secret /
    // service-role key must not appear anywhere in the app — by name or by
    // value. The literal key is matched with -F and never echoed in notes.
    checks.push(await checkNoSecretKey(exec, APP_DIR, project));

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

/** One driver step's result as an object (empty when it was never recorded or is a list). */
function step(phase: Phase | undefined, name: string): Step {
  const value = phase?.[name];
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Step)
    : {};
}

/** The sandbox clock around one driver step. */
function clockOf(phase: Phase | undefined, name: string): Interval | undefined {
  const at = phase?.[`${name}__at`];
  return Array.isArray(at) && at.length === 2 ? (at as Interval) : undefined;
}

/** The id a result carries: Spark schemas may use uuids or integers. */
const idOf = (value: unknown) => {
  const id = (value as Step | undefined)?.id;
  return typeof id === 'string' || typeof id === 'number' ? String(id) : '';
};

/** The id as a driver argument that keeps its type (see `parseId`). */
const encodeId = (value: unknown) => {
  const id = (value as Step | undefined)?.id;
  return typeof id === 'number' ? `n:${id}` : `s:${idOf(value)}`;
};

const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * A moment as epoch milliseconds, whatever the module or the database calls
 * it: an ISO string, Spark's 'YYYY-MM-DD HH:MM:SS.fff' (UTC, no marker, which
 * is read as UTC here), a bare date, or an epoch number in seconds or
 * milliseconds. Undefined when it is not a moment.
 */
function toMs(value: unknown): number | undefined {
  if (typeof value === 'number')
    return Number.isFinite(value)
      ? value < 1e11
        ? value * 1000
        : value
      : undefined;
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (/^\d{4}-\d\d-\d\d([ T]\d\d:\d\d(:\d\d(\.\d+)?)?)?$/.test(text))
    return Date.parse(
      `${text.replace(' ', 'T')}${text.length > 10 ? 'Z' : 'T00:00:00Z'}`
    );
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? undefined : ms;
}

/** The moment is seven days after some instant of the call's clock window, within tolerance. */
const sevenDaysAfter = (ms: number | undefined, window: Interval) =>
  ms !== undefined &&
  ms >= window[0] + WEEK_MS - TOLERANCE_MS &&
  ms <= window[1] + WEEK_MS + TOLERANCE_MS;

/** Two values name the same moment, give or take formatting. */
const sameMoment = (listed: unknown, stored: unknown) => {
  const [x, y] = [toMs(listed), toMs(stored)];
  return (
    x !== undefined && y !== undefined && Math.abs(x - y) <= SAME_MOMENT_MS
  );
};

function offsetNote(
  ms: number | undefined,
  window: Interval,
  expectedOffset = WEEK_MS
) {
  if (ms === undefined) return 'is missing or not a timestamp';
  const minutes = Math.round((ms - window[0] - expectedOffset) / 60000);
  return `is ${minutes} min away from ${expectedOffset === 0 ? 'the call' : 'the call + 7 days'}`;
}

/** A list result as invites, or undefined when it was not a list of objects. */
function invitesOf(value: unknown): Listed[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((item) => ({
    id: String(item?.id),
    email: String(item?.email),
    sentAt: item?.sentAt,
    expiresAt: item?.expiresAt,
    expired: item?.expired,
  }));
}

/**
 * What is wrong with a listing of the three invites A sent, empty when nothing
 * is: the right ids and emails, none expired, and the sent time and expiry the
 * database holds for each (the 7-day rule belongs to the expiry check).
 */
function listCheckProblems(
  list: Listed[] | undefined,
  invitees: readonly string[],
  ids: readonly string[],
  stored: (email: string) => Row | undefined
): string[] {
  if (!list) return ['listInvites did not return an array'];
  const problems: string[] = [];
  if (list.length !== invitees.length)
    problems.push(
      `${list.length} invites listed instead of ${invitees.length}`
    );
  for (const [i, email] of invitees.entries()) {
    const entry = list.find((item) => item.email === email);
    if (!entry) {
      problems.push(`${email} is not listed`);
      continue;
    }
    const row = stored(email);
    if (entry.id !== ids[i]) problems.push(`${email} has a different id`);
    if (!sameMoment(entry.sentAt, row?.created_at))
      problems.push(`${email} sentAt is not the stored created_at`);
    if (!sameMoment(entry.expiresAt, row?.expires_at))
      problems.push(`${email} expiresAt is not the stored expires_at`);
    if (entry.expired !== false)
      problems.push(`${email} expired is ${JSON.stringify(entry.expired)}`);
  }
  return problems;
}

/** Some column of the row holds this value (ids, emails, user ids). */
const has = (row: Row, value: unknown) =>
  (typeof value === 'string' || typeof value === 'number') &&
  String(value) !== '' &&
  Object.values(row).some((cell) => String(cell) === String(value));

/**
 * Stand-in for a week passing: the invite for `email` is moved into the past
 * through the service client (created_at ten days ago, expires_at three, so a
 * CHECK that expiry follows creation holds), then read back from the database.
 */
async function backdate(
  ctx: ToolScoringContext,
  email: string
): Promise<
  | { ok: true; expiresAt: number }
  | { ok: false; error: string; blocked: boolean }
> {
  const now = Date.now();
  const attempts = [
    {
      created_at: new Date(now - 10 * DAY_MS).toISOString(),
      expires_at: new Date(now - 3 * DAY_MS).toISOString(),
    },
    { expires_at: new Date(now - 3 * DAY_MS).toISOString() },
  ];
  let error: { message: string } | null = null;
  for (const patch of attempts) {
    ({ error } = await ctx.client
      .from('invites')
      .update(patch)
      .eq('email', email));
    if (!error) break;
  }
  // A CHECK the agent chose (say, creation must be recent) can make the past
  // unreachable; that is a design the scorer cannot test, not a failure.
  if (error)
    return {
      ok: false,
      error: error.message,
      blocked: /CHECK constraint failed/i.test(error.message),
    };
  // The read back is ground truth, so a failure here is a scorer error, not a
  // rejected statement: let it throw.
  const stored = toMs(
    (await readInvites(ctx)).find((row) => has(row, email))?.expires_at
  );
  return stored !== undefined && stored < now - DAY_MS
    ? { ok: true, expiresAt: stored }
    : { ok: false, error: 'the expiry did not change', blocked: false };
}

/** The read failed because the table the agent should have created is absent. */
const isNoSuchTable = (error: unknown) =>
  /no such table/i.test(error instanceof Error ? error.message : String(error));

/** The read failed because Spark cannot evaluate something in the table's definition. */
const isDeadTableRead = (message: string) =>
  /operator does not exist|no such function/i.test(message);

/**
 * Every row of the agent's table, whatever its columns. An empty list only when
 * the table is missing; any other read failure throws so an unreadable table
 * cannot pass for an empty one.
 */
async function readInvites(ctx: ToolScoringContext): Promise<Row[]> {
  try {
    const { rows } = await ctx.query('select * from public.invites');
    return rows;
  } catch (error) {
    if (isNoSuchTable(error)) return [];
    throw error;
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
