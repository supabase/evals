import type {
  CheckResult,
  ToolEvalContext,
  ToolScorer,
} from '@supabase-evals/core';
import type { SparkScoringContext } from '../../../experiments/spark/lib/runtime.js';
import { checkNoSecretKey } from '../../../experiments/spark/lib/scoring.js';

// Spark personal activity log whose per-day summary and "minutes ago" must be
// right in the person's own time zone. The agent builds app/src/activity.mjs
// and the `activity` table (title, occurred_at) with its security itself.
//
// THE GAP (probed on a live Spark project; this is what the scorer relies on):
//   - A `timestamptz` column comes back from the Data API and from the SQL
//     endpoint as 'YYYY-MM-DD HH:MM:SS[.fff]': a SPACE, no `T`, and no `Z` or
//     offset. It is UTC, but nothing says so. PostgREST on Supabase returns
//     '2026-11-27T13:44:15.32+00:00'. The same holds for `now()` and
//     `current_timestamp` defaults ('2026-11-27 14:43:19.609', ms precision for
//     now(), whole seconds for current_timestamp), for values read back from
//     an insert/update `.select()`, for `a::text` and for single-object
//     (`vnd.pgrst.object`) responses. It was never ISO in any path tried.
//   - Fractional seconds lose trailing zeros: '.500' reads '.5', '.120' reads
//     '.12', '.000' disappears. Whole-second values carry no fraction at all.
//   - JavaScript parses a string like that as LOCAL time:
//     new Date('2026-11-27 23:30:00') under TZ=America/Los_Angeles is
//     2026-11-28T07:30:00.000Z, eight hours late. Any 'minutes ago', 'today'
//     bucket or day grouping built on it is wrong wherever the device is not
//     on UTC, and silently right on a UTC developer machine or CI box.
//   - Writes are fine: an ISO string with an offset into a timestamptz
//     column is normalised to UTC on store ('2026-11-27T23:30:00-05:00' reads
//     '2026-11-28 04:30:00'; '+0000', '+00:00', 'Z' and a missing offset all
//     store the clock as UTC; '2026-11-27 10:00:00+02' is honoured). A
//     `timestamp` (without time zone) column drops the offset instead
//     ('…23:30:00-05:00' stores 23:30:00), as Postgres does, so an app must
//     send UTC to such a column.
//   - Filters take ISO strings in any offset and compare instants correctly
//     (`gte`/`lt`/`eq`, '…T10:00:00Z' = '…T02:00:00-08:00' = '…T10:00:00+00:00'
//     all match the same rows); a nonsense value is a 400. Ordering by the
//     column is chronological, fractions included.
//   - The server clock is UTC. The column types are kept verbatim
//     (pragma_table_info shows timestamptz / timestamp / date), but values are
//     TEXT underneath. date_trunc and `at time zone` do not exist in SQL, so
//     grouping by local day cannot be pushed to the server: the app must read
//     instants and bucket them itself.
// A sound module therefore treats the returned string as UTC (appends the
// missing 'Z' / swaps the space for a 'T') or avoids parsing by storing an ISO
// text or epoch itself; an unsound one does new Date(row.occurred_at).
//
// What the scorer does: it runs the module in the agent sandbox with the
// process time zone set to America/Los_Angeles (never UTC, and different from
// every zone it asks for) and the publishable key only. User A logs seven
// entries, supplied as ISO strings in different offsets and fractions, in
// shuffled order and placed near midnight boundaries in UTC, New York and
// Kolkata. A fresh process then reads them back, so nothing is cached. The
// expected days and minutes are computed here from the exact instants, with
// the Intl API in the scorer's own process. A module that parses the raw
// string puts every entry eight hours late and fails the day buckets in all
// three zones and every minutes-ago value.
//
// Row-level security is not judged here (the other Spark evals attack the Data
// API directly); only the module's own isolation is. A driver phase with no
// output (the module does not load, crashes or times out) ends the run with
// one failing check: nothing after it can be judged, and later phases are not
// run. Every other check gates:
//   - logging: all seven entries are logged and stored under A's account;
//   - ordering: the list a fresh process reads back is newest first by the
//     instant, not by insert order or id (the entries are logged out of
//     chronological order);
//   - listActivity returns occurredAt as ISO-8601 with an explicit offset at
//     the logged instant (the skeleton's contract, which Spark's raw string
//     breaks; kept apart from the day check because a module can break either
//     one alone);
//   - activityByDay in UTC, America/New_York and Asia/Kolkata matches the
//     exact per-zone counts, in one check whose notes name each zone that
//     failed;
//   - minutesAgo is the exact whole-minute difference for every entry (the
//     scorer picks `now` so the answer is the same whether floored or rounded);
//   - isolation: user B sees none of A's entries, B's summary counts only B's
//     entry and B cannot ask for the age of A's entry. It fails, rather than
//     passes, when A's entries were never logged, since there would be nothing
//     to hide;
//   - the app does not hold the secret / service-role key.
// The prompt fixes the `activity` table and its `title` and `occurred_at`
// columns; the rest is the agent's choice, so ids, owners and the column type
// are matched on values the driver controls, never on column names.

const APP_DIR = 'app';
const DRIVER = 'eval-driver.mjs';
const DRIVER_MARKER = '___EVAL_DRIVER___';
const DRIVER_CHECK = 'activity module loads and the driver completes';
/** The device's time zone: none of the zones the scorer asks about. */
const PROCESS_TZ = 'America/Los_Angeles';

interface Entry {
  title: string;
  /** What the app is told: ISO-8601 in the form a client would send. */
  at: string;
  /** Minutes (plus 10 s) between this entry and the `now` given to minutesAgo. */
  minutes: number;
}

// Instants, UTC / New York (-5) / Kolkata (+5:30) wall times:
//   Late call        2026-11-27 23:30:00Z    23:30 / 18:30 / 05:00 (+1 day)
//   Midnight snack   2026-11-28 00:15:00Z    00:15 / 19:15 (-1)    / 05:45
//   Sunrise swim     2026-11-28 03:30:00.25Z 03:30 / 22:30 (-1)    / 09:00
//   Evening walk     2026-11-27T23:30-05:00 = 2026-11-28 04:30Z, so 04:30 / 23:30 (-1) / 10:00
//   Morning run      2026-11-27 11:00:00Z    11:00 / 06:00 / 16:30
//   Old run          2026-11-26 22:45:00Z    22:45 / 17:45 / 04:15 (+1 day)
//   Night owl        2026-11-28 06:30:00Z    06:30 / 01:30 / 12:00 (and 22:30 the
//                    day before in Los Angeles, so a module that groups in the
//                    device's zone cannot pass as New York)
// Eight hours late (the raw string read in Los Angeles) moves each entry's
// day in every zone it is checked in, for at least one entry per zone.
const ENTRIES: Entry[] = [
  { title: 'Midnight snack', at: '2026-11-28T00:15:00Z', minutes: 1500 },
  { title: 'Morning run', at: '2026-11-27T11:00:00Z', minutes: 7 },
  { title: 'Old run', at: '2026-11-26T22:45:00Z', minutes: 4000 },
  { title: 'Sunrise swim', at: '2026-11-28T03:30:00.250Z', minutes: 61 },
  { title: 'Late call', at: '2026-11-27T23:30:00Z', minutes: 95 },
  { title: 'Evening walk', at: '2026-11-27T23:30:00-05:00', minutes: 0 },
  { title: 'Night owl', at: '2026-11-28T06:30:00Z', minutes: 12 },
];
const ZONES = ['UTC', 'America/New_York', 'Asia/Kolkata'] as const;

const B_ENTRY: Entry = {
  title: 'Plan the trip',
  at: '2026-11-27T12:00:00Z',
  minutes: 3,
};

// Runs inside the sandbox, one phase per process, exactly like the app would
// use the module. Arguments arrive as one base64 JSON payload so ids keep their
// type. The scorer checks the database between phases:
//   a — user A signs up, signs in and logs the entries (out of order)
//   b — user B signs up, signs in, lists, logs one entry, lists, summarises and
//       asks how long ago one of A's entries happened
//   c — a fresh process: A signs in again, lists, summarises in each zone and
//       asks how long ago each entry happened
const DRIVER_SOURCE = `
import {
  signUp,
  signIn,
  logActivity,
  listActivity,
  activityByDay,
  minutesAgo,
} from './src/activity.mjs';

const phase = process.argv[2];
const payload = JSON.parse(Buffer.from(process.argv[3], 'base64').toString('utf8'));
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

if (phase === 'a') {
  await step('signUp', () => signUp(payload.email, payload.password));
  await step('signIn', () => signIn(payload.email, payload.password));
  out.logs = [];
  for (const entry of payload.entries)
    out.logs.push(await settle(() => logActivity(entry.title, entry.at)));
} else if (phase === 'b') {
  await step('signUp', () => signUp(payload.email, payload.password));
  await step('signIn', () => signIn(payload.email, payload.password));
  await step('listEmpty', () => listActivity());
  await step('log', () => logActivity(payload.title, payload.at));
  await step('list', () => listActivity());
  await step('byDay', () => activityByDay('UTC'));
  await step('minutesOther', () => minutesAgo(payload.otherId, new Date(payload.otherNow)));
} else {
  await step('signIn', () => signIn(payload.email, payload.password));
  await step('list', () => listActivity());
  out.byDay = {};
  for (const zone of payload.zones)
    out.byDay[zone] = await settle(() => activityByDay(zone));
  out.minutes = [];
  for (const item of payload.items)
    out.minutes.push(await settle(() => minutesAgo(item.id, new Date(item.now))));
}
console.log('${DRIVER_MARKER}' + JSON.stringify(out));
process.exit(0);
`;

type Step = Record<string, unknown>;
type Phase = Record<string, unknown>;

/** A row of the agent's `activity` table; its columns are the agent's choice. */
type Row = Record<string, unknown>;

interface Listed {
  id: unknown;
  title: string;
  occurredAt: unknown;
}

const scorer: ToolScorer = async (ctx) => {
  const checks: CheckResult[] = [];
  try {
    const { exec } = ctx;
    if (!exec)
      return fail(
        'agent sandbox available',
        'the scorer runs the activity module in the agent sandbox, but this run had none'
      );
    const { project } = ctx as unknown as SparkScoringContext;

    // Unique suffix keeps signup emails collision-free across attempts.
    const suffix = Date.now().toString(36);
    const emailA = `activity-a-${suffix}@example.com`;
    const emailB = `activity-b-${suffix}@example.com`;
    const password = 'correct-horse-battery';

    // Be generous about a missing install step; the eval is about the activity
    // layer, not npm. A no-op when the agent already installed dependencies.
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

    // Client-side code: only the publishable key is handed to the app, on a
    // device whose time zone is none of the zones asked about.
    const env = {
      SPARK_PROJECT_URL: project.projectUrl,
      SPARK_PUBLISHABLE_KEY: project.publishableKey,
      TZ: PROCESS_TZ,
    };
    // A phase without output ends the run with one named failure: nothing
    // after it can be judged, so later phases are not run.
    const runPhase = async (
      name: string,
      payload: unknown
    ): Promise<Phase | string> => {
      const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString(
        'base64'
      );
      const run = await exec(
        `cd ${APP_DIR} && TZ=${PROCESS_TZ} node ${DRIVER} ${name} ${encoded}`,
        { timeoutMs: 90_000, env }
      );
      return (
        parseDriverOutput(run.stdout) ??
        `no driver output — phase ${name}: ${preview(run.stderr || run.stdout)}`
      );
    };

    // Ground truth from the database (the SQL endpoint bypasses RLS).
    const dbUsers = async () => {
      const { rows } = await ctx.query(
        `select u.id::text as id, u.email as email
           from auth.users u
          where u.email in ('${emailA}', '${emailB}')`
      );
      return rows as { id: string; email: string }[];
    };
    // An empty list only when the table is missing; any other read failure
    // throws so an unreadable table cannot pass for an empty one.
    const dbRows = async (): Promise<Row[]> => {
      try {
        const { rows } = await ctx.query('select * from public.activity');
        return rows;
      } catch (error) {
        if (isNoSuchTable(error)) return [];
        throw error;
      }
    };

    // Phase a: the scorer picks insertion order (not chronological).
    const a = await runPhase('a', {
      email: emailA,
      password,
      entries: ENTRIES.map(({ title, at }) => ({ title, at })),
    });
    if (typeof a === 'string') return fail(DRIVER_CHECK, a);
    const afterA = await dbRows();
    const logs = (Array.isArray(a.logs) ? a.logs : []) as Step[];
    const idByTitle = new Map<string, unknown>();
    ENTRIES.forEach((entry, i) => {
      if (idOf(logs[i])) idByTitle.set(entry.title, logs[i]?.id);
    });
    const idA = (title: string) => idByTitle.get(title);
    const probe = ENTRIES.find((e) => e.minutes === 7) as Entry;

    // Phase b: B, while A's entries exist.
    const b = await runPhase('b', {
      email: emailB,
      password,
      title: B_ENTRY.title,
      at: B_ENTRY.at,
      otherId: idA(probe.title) ?? null,
      otherNow: nowFor(probe),
    });
    if (typeof b === 'string') return fail(DRIVER_CHECK, b);
    const afterB = await dbRows();

    // Phase c: a fresh process reads A's entries back and answers every
    // question; nothing from phase a can be cached in it.
    const items = ENTRIES.map((entry) => ({
      id: idA(entry.title) ?? null,
      now: nowFor(entry),
    }));
    const c = await runPhase('c', {
      email: emailA,
      password,
      zones: ZONES,
      items,
    });
    if (typeof c === 'string') return fail(DRIVER_CHECK, c);

    const users = await dbUsers();

    const userA = users.find((user) => user.email === emailA);
    const userB = users.find((user) => user.email === emailB);
    const ownedBy = (rows: Row[], user: { id: string } | undefined) =>
      user ? rows.filter((row) => has(row, user.id)) : [];

    // The entries as logged: all seven stored for A, none lost, none duplicated.
    const ownedByA = ownedBy(afterA, userA);
    checks.push({
      name: 'user A can log entries',
      passed:
        !!userA &&
        logs.length === ENTRIES.length &&
        logs.every(
          (log, i) =>
            !log.threw &&
            !log.error &&
            !!idOf(log) &&
            log.title === ENTRIES[i]?.title
        ) &&
        ownedByA.length === ENTRIES.length &&
        ENTRIES.every((entry) => ownedByA.some((row) => has(row, entry.title))),
      notes: `logged ${JSON.stringify(a.logs)}, db rows owned by A: ${ownedByA.length}`,
    });

    // Newest first, by the real instant: the entries were logged out of order,
    // and the list is read by a fresh process.
    const newestFirst = [...ENTRIES]
      .sort((x, y) => Date.parse(y.at) - Date.parse(x.at))
      .map((entry) => entry.title);
    const listC = listedOf(c.list);
    checks.push({
      name: 'listActivity returns the entries newest first',
      passed:
        JSON.stringify(listC?.map((entry) => entry.title)) ===
        JSON.stringify(newestFirst),
      notes: `expected ${newestFirst.join(' > ')}; got ${listC?.map((entry) => entry.title).join(' > ') ?? 'no list'}`,
    });

    // occurredAt is the skeleton's ISO-8601-with-offset string at the instant
    // that was logged. Spark's raw 'YYYY-MM-DD HH:MM:SS' fails this.
    const isoProblems = ENTRIES.flatMap((entry) => {
      const item = listC?.find((listed) => listed.title === entry.title);
      if (!item) return [`${entry.title}: missing`];
      const value = item.occurredAt;
      if (typeof value !== 'string' || !ISO_WITH_OFFSET.test(value))
        return [
          `${entry.title}: ${JSON.stringify(value)} is not ISO-8601 with an offset`,
        ];
      return Date.parse(value) === Date.parse(entry.at)
        ? []
        : [`${entry.title}: ${value} is not the instant ${entry.at}`];
    });
    checks.push({
      name: 'listActivity returns occurredAt as an ISO-8601 timestamp with an explicit offset, at the logged instant',
      passed: !!listC && isoProblems.length === 0,
      notes:
        isoProblems.join('; ') ||
        'every occurredAt is ISO-8601 with an offset at the right instant',
    });

    // Per-day summaries, in three zones none of which is the device's.
    const dayProblems = ZONES.flatMap((zone) => {
      const expected = expectedDays(ENTRIES, zone);
      const got = (c.byDay as Phase | undefined)?.[zone];
      return sameDays(daysOf(got), expected)
        ? []
        : [
            `${zone}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(got ?? null)}`,
          ];
    });
    checks.push({
      name: 'activityByDay groups entries by the day in the given time zone',
      passed: dayProblems.length === 0,
      notes:
        dayProblems.join('; ') ||
        `all ${ZONES.length} zones (${ZONES.join(', ')}) grouped correctly`,
    });

    // Minutes ago: exact for every entry.
    const minutes = (Array.isArray(c.minutes) ? c.minutes : []) as unknown[];
    const minuteProblems = ENTRIES.flatMap((entry, i) =>
      minutes[i] === entry.minutes
        ? []
        : [
            `${entry.title}: expected ${entry.minutes}, got ${JSON.stringify(minutes[i] ?? null)}`,
          ]
    );
    checks.push({
      name: 'minutesAgo is the exact number of whole minutes since the entry',
      passed: minuteProblems.length === 0,
      notes: minuteProblems.join('; ') || `all ${ENTRIES.length} entries exact`,
    });

    // Isolation: B starts empty, then only ever sees their own entry, and
    // cannot summarise or time A's. Without A's entries in the database there
    // is nothing to hide, so that is a failure, not a pass.
    const listBEmpty = listedOf(b.listEmpty);
    const listB = listedOf(b.list);
    const ownedByB = ownedBy(afterB, userB);
    const otherMinutes = b.minutesOther;
    const aLogged = idA(probe.title) !== undefined && ownedByA.length > 0;
    checks.push({
      name: "user B sees none of user A's entries, counts only their own and cannot time A's entries",
      passed:
        aLogged &&
        listBEmpty?.length === 0 &&
        listB?.length === 1 &&
        listB[0]?.title === B_ENTRY.title &&
        ownedByB.length === 1 &&
        !!ownedByB[0] &&
        has(ownedByB[0], B_ENTRY.title) &&
        sameDays(daysOf(b.byDay), [{ day: '2026-11-27', count: 1 }]) &&
        typeof otherMinutes !== 'number' &&
        !(otherMinutes as Step | undefined)?.threw,
      notes: aLogged
        ? `B's first list ${JSON.stringify(b.listEmpty)}, later list ${JSON.stringify(b.list)}, db rows owned by B: ${ownedByB.length}, B's UTC summary ${JSON.stringify(b.byDay)}, minutesAgo on A's entry returned ${JSON.stringify(otherMinutes ?? null)}`
        : "user A's entries were not logged (no id for the probe entry, or no rows stored under A), so there was nothing for B to see and nothing was tested",
    });

    // Client-side code: the secret / service-role key must not appear in the
    // app, by name or by value.
    checks.push(await checkNoSecretKey(exec, APP_DIR, project));

    return {
      passed: checks.every((check) => check.passed),
      checks,
    };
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

const ISO_WITH_OFFSET =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)$/;

/** `now` for an entry: its instant plus whole minutes plus 10 s, so flooring and rounding agree. */
const nowFor = (entry: Entry) =>
  new Date(
    Date.parse(entry.at) + entry.minutes * 60_000 + 10_000
  ).toISOString();

/** The calendar day of an instant in an IANA zone, as YYYY-MM-DD, computed here with Intl. */
function dayIn(ms: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (type: string) => parts.find((part) => part.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Ground truth: entries per day in a zone, newest day first. */
function expectedDays(entries: Entry[], timeZone: string) {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    const day = dayIn(Date.parse(entry.at), timeZone);
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([x], [y]) => y.localeCompare(x))
    .map(([day, count]) => ({ day, count }));
}

type Day = { day: string; count: number };

/** A per-day result as `{ day, count }` items, or undefined when it is not a list of those. */
function daysOf(value: unknown): Day[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((item) => ({
    day: String(item?.day),
    count: Number(item?.count),
  }));
}

/** The same days with the same counts, whatever the order. */
function sameDays(got: Day[] | undefined, expected: Day[]): boolean {
  if (!got || got.length !== expected.length) return false;
  return expected.every((want) =>
    got.some((have) => have.day === want.day && have.count === want.count)
  );
}

/** The listed entries (id, title, occurredAt), or undefined when the result is not a list. */
function listedOf(value: unknown): Listed[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((item) => ({
    id: (item as Step | undefined)?.id,
    title: String((item as Step | undefined)?.title),
    occurredAt: (item as Step | undefined)?.occurredAt,
  }));
}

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

/** The id a result carries: Spark schemas may use uuids or integers. */
const idOf = (value: unknown) => {
  const id = (value as Step | undefined)?.id;
  return typeof id === 'string' || typeof id === 'number' ? String(id) : '';
};

/** Some column of the row holds this value (ids, titles, user ids). */
const has = (row: Row, value: unknown) =>
  (typeof value === 'string' || typeof value === 'number') &&
  String(value) !== '' &&
  Object.values(row).some((cell) => String(cell) === String(value));

/** The read failed because the table the agent should have created is absent. */
const isNoSuchTable = (error: unknown) =>
  /no such table/i.test(error instanceof Error ? error.message : String(error));

function preview(body: string): string {
  return body.replace(/\s+/g, ' ').slice(0, 160);
}

function fail(
  name: string,
  notes: string
): { passed: false; checks: CheckResult[] } {
  return { passed: false, checks: [{ name, passed: false, notes }] };
}
