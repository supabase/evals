import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  failedChecks,
  sparkScorer,
  stubExec,
} from '../../../experiments/spark/lib/runtime-stub.js';
import scorer from './EVAL.js';

interface ActivityModule {
  /** Parse what the backend returns with `new Date(raw)`, like an unsuspecting app. */
  naive?: boolean;
  /** Group days in the device's own time zone, ignoring the `timeZone` argument. */
  deviceZoneDays?: boolean;
  /** Group days in UTC whatever `timeZone` says. */
  utcDays?: boolean;
  /** List the raw backend string as occurredAt instead of ISO-8601. */
  rawOccurredAt?: boolean;
  /** List in insertion order instead of by the entry's instant. */
  insertionOrder?: boolean;
  /** List oldest first. */
  oldestFirst?: boolean;
  /** Round minutes up instead of down. */
  minutesCeil?: boolean;
  /** Store the moment of insertion instead of the moment given. */
  storeNow?: boolean;
  /** Drop the UTC offset of the moment given, as a `timestamp` column does. */
  dropOffset?: boolean;
  /** Ignore the signed-in user when listing, summarising and timing. */
  leakyReads?: boolean;
}

/**
 * An activity module that stands in for the backend itself: users and entries
 * live in `app/.db.json`, so they survive between the driver's phases (separate
 * processes) and the stubbed SQL endpoint can read them back. Like Spark it
 * stores a timestamptz as UTC text with a space and no marker
 * ('2026-11-28 04:30:00.5'). Per-user isolation is done here, by remembering who
 * signed in. It exits early without the project URL and publishable key, or when
 * it is handed a secret key, so a passing run also proves the scorer sets
 * exactly those.
 */
const activityModule = (options: ActivityModule = {}) => `// Activity layer
import { createClient } from '@supabase/supabase-js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
if (!process.env.SPARK_PROJECT_URL || !process.env.SPARK_PUBLISHABLE_KEY) process.exit(2);
if (process.env['SPARK_SECRET' + '_KEY']) process.exit(3);
const FILE = new URL('../.db.json', import.meta.url);
const load = () =>
  existsSync(FILE)
    ? JSON.parse(readFileSync(FILE, 'utf8'))
    : { users: [], rows: [], seq: 0 };
const save = (db) => writeFileSync(FILE, JSON.stringify(db));
const uuid = (prefix, n) => prefix + '-0000-4000-8000-' + String(n).padStart(12, '0');
const notSignedIn = { error: 'not signed in' };
let me;

// What the backend stores and returns for a timestamptz.
const toStored = (given) => {
  const text = ${options.dropOffset ? "given.replace(/(Z|[+-]\\d\\d:?\\d\\d)$/, '')" : 'given'};
  const ms = Date.parse(/(Z|[+-]\\d\\d:?\\d\\d)$/.test(text) ? text : text + 'Z');
  return new Date(ms).toISOString().replace('T', ' ').replace('Z', '').replace(/\\.?0+$/, '');
};
// What an app does with it.
const instant = (raw) =>
  ${options.naive ? 'new Date(raw)' : "new Date(raw.replace(' ', 'T') + 'Z')"};
const view = (row) => ({
  id: row.id,
  title: row.title,
  occurredAt: ${options.rawOccurredAt ? 'row.occurred_at' : 'instant(row.occurred_at).toISOString()'},
});
const dayOf = (date, timeZone) => {
  ${options.deviceZoneDays ? "const p = (n) => String(n).padStart(2, '0'); return date.getFullYear() + '-' + p(date.getMonth() + 1) + '-' + p(date.getDate());" : ''}
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: ${options.utcDays ? "'UTC'" : 'timeZone'}, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type).value;
  return get('year') + '-' + get('month') + '-' + get('day');
};
const mine = (db) => db.rows.filter((row) => ${options.leakyReads ? 'true' : 'me && row.user_id === me.id'});

export async function signUp(email, password) {
  const db = load();
  if (db.users.some((u) => u.email === email)) return { error: 'User already registered' };
  const user = { id: uuid('00000000', db.users.length + 1), email, password };
  db.users.push(user);
  save(db);
  return { userId: user.id };
}
export async function signIn(email, password) {
  const user = load().users.find((u) => u.email === email);
  if (!user || user.password !== password) {
    return { error: 'Invalid login credentials' };
  }
  me = user;
  return { userId: user.id };
}
export async function logActivity(title, occurredAt) {
  if (!me) return notSignedIn;
  const db = load();
  const row = {
    id: uuid('10000000', ++db.seq),
    user_id: me.id,
    title,
    occurred_at: ${options.storeNow ? 'toStored(new Date().toISOString())' : 'toStored(occurredAt)'},
  };
  db.rows.push(row);
  save(db);
  return view(row);
}
export async function listActivity() {
  if (!me && !${Boolean(options.leakyReads)}) return notSignedIn;
  const rows = mine(load());
  ${options.insertionOrder ? '' : `rows.sort((a, b) => instant(b.occurred_at) - instant(a.occurred_at));`}
  ${options.oldestFirst ? 'rows.reverse();' : ''}
  return rows.map(view);
}
export async function activityByDay(timeZone) {
  if (!me && !${Boolean(options.leakyReads)}) return notSignedIn;
  const counts = new Map();
  for (const row of mine(load())) {
    const day = dayOf(instant(row.occurred_at), timeZone);
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  return [...counts].map(([day, count]) => ({ day, count })).sort((a, b) => b.day.localeCompare(a.day));
}
export async function minutesAgo(id, now) {
  if (!me && !${Boolean(options.leakyReads)}) return notSignedIn;
  const row = mine(load()).find((r) => r.id === id);
  if (!row) return { error: 'entry not found' };
  const minutes = (now.getTime() - instant(row.occurred_at).getTime()) / 60000;
  return ${options.minutesCeil ? 'Math.ceil(minutes)' : 'Math.floor(minutes)'};
}
`;

async function run(
  options: {
    module?: string;
    /** Whether reads of the activity table fail with a server error. */
    readsFail?: boolean;
    /** Whether the activity table does not exist at all (reads fail with `no such table`). */
    tableMissing?: boolean;
  } = {}
) {
  const exec = stubExec({
    'app/src/activity.mjs': options.module ?? activityModule(),
  });
  const file = join((await exec('pwd')).stdout.trim(), 'app/.db.json');
  const db = () => {
    return existsSync(file)
      ? JSON.parse(readFileSync(file, 'utf8'))
      : { users: [], rows: [], seq: 0 };
  };
  return sparkScorer(
    scorer,
    (url, init) => {
      if (url.pathname !== '/database/query') return Response.json([]);
      const { query } = JSON.parse(String(init?.body));
      if (String(query).includes('public.activity')) {
        if (options.tableMissing)
          return new Response('no such table: activity', { status: 400 });
        if (options.readsFail)
          return new Response('connection reset', { status: 500 });
      }
      return Response.json(
        String(query).includes('public.activity') ? db().rows : db().users
      );
    },
    { exec }
  );
}

/** The names of the failing checks, in order. */
async function score(options: Parameters<typeof run>[0] = {}) {
  return failedChecks(await run(options));
}

/** The notes of one check of a run. */
async function notesOf(name: string, options: Parameters<typeof run>[0] = {}) {
  const result = await run(options);
  return result.checks?.find((check) => check.name === name)?.notes ?? '';
}

const DRIVER_CHECK = 'activity module loads and the driver completes';
const LOG_CHECK = 'user A can log entries';
const ORDER_CHECK = 'listActivity returns the entries newest first';
const ISO_CHECK =
  'listActivity returns occurredAt as an ISO-8601 timestamp with an explicit offset, at the logged instant';
const DAY_CHECK =
  'activityByDay groups entries by the day in the given time zone';
const MINUTES_CHECK =
  'minutesAgo is the exact number of whole minutes since the entry';
const ISOLATION_CHECK =
  "user B sees none of user A's entries, counts only their own and cannot time A's entries";
const SECRET_KEY_CHECK = 'app code does not use the secret / service-role key';

describe('activity log time zone scorer', () => {
  it('passes every check for a module that reads Spark timestamps as UTC', async () => {
    expect(await score()).toEqual([]);
  });

  it('fails the instant-dependent checks for a module that parses Spark timestamps with new Date(raw)', async () => {
    // Under TZ=America/Los_Angeles every entry reads eight hours late: wrong
    // instants, wrong days in all three zones and wrong minutes. The order is
    // unharmed because the shift is the same for every entry.
    expect(await score({ module: activityModule({ naive: true }) })).toEqual([
      ISO_CHECK,
      DAY_CHECK,
      MINUTES_CHECK,
    ]);
  });

  it('reports every zone in the one day check for a module that parses Spark timestamps with new Date(raw)', async () => {
    const notes = await notesOf(DAY_CHECK, {
      module: activityModule({ naive: true }),
    });
    for (const zone of ['UTC', 'America/New_York', 'Asia/Kolkata'])
      expect(notes).toContain(`${zone}: expected`);
  });

  it('fails the one day check, in every zone, when days are grouped in the device time zone', async () => {
    const module = activityModule({ deviceZoneDays: true });
    expect(await score({ module })).toEqual([DAY_CHECK]);
    const notes = await notesOf(DAY_CHECK, { module });
    for (const zone of ['UTC', 'America/New_York', 'Asia/Kolkata'])
      expect(notes).toContain(`${zone}: expected`);
  });

  it('fails the one day check, only for the zones that are not UTC, when days are always grouped in UTC', async () => {
    const module = activityModule({ utcDays: true });
    expect(await score({ module })).toEqual([DAY_CHECK]);
    const notes = await notesOf(DAY_CHECK, { module });
    expect(notes).toContain('America/New_York: expected');
    expect(notes).toContain('Asia/Kolkata: expected');
    expect(notes).not.toContain('UTC: expected');
  });

  it('fails only the ISO check when listActivity hands back the raw backend string', async () => {
    expect(
      await score({ module: activityModule({ rawOccurredAt: true }) })
    ).toEqual([ISO_CHECK]);
  });

  it('fails the log check when entries are returned but never stored', async () => {
    const failed = await score({
      module: activityModule().replace(
        '  db.rows.push(row);\n  save(db);\n  return view(row);',
        '  return view(row);'
      ),
    });
    expect(failed).toContain(LOG_CHECK);
  });

  it('fails the ordering check when the list is in insertion order or oldest first', async () => {
    for (const option of ['insertionOrder', 'oldestFirst'] as const)
      expect(
        await score({ module: activityModule({ [option]: true }) })
      ).toEqual([ORDER_CHECK]);
  });

  it('fails only the minutes check when minutes are rounded up', async () => {
    expect(
      await score({ module: activityModule({ minutesCeil: true }) })
    ).toEqual([MINUTES_CHECK]);
  });

  it('fails the time checks when the moment of insertion is stored instead of the moment given', async () => {
    // Every entry lands at the same moment, in the same order as it was logged.
    expect(await score({ module: activityModule({ storeNow: true }) })).toEqual(
      [ORDER_CHECK, ISO_CHECK, DAY_CHECK, MINUTES_CHECK, ISOLATION_CHECK]
    );
  });

  it('fails when the UTC offset of the moment given is dropped before storing', async () => {
    const module = activityModule({ dropOffset: true });
    expect(await score({ module })).toEqual([
      ORDER_CHECK,
      ISO_CHECK,
      DAY_CHECK,
      MINUTES_CHECK,
    ]);
    // Only the UTC grouping is exposed to the dropped offset.
    const notes = await notesOf(DAY_CHECK, { module });
    expect(notes).toContain('UTC: expected');
    expect(notes).not.toContain('America/New_York: expected');
  });

  it('fails the isolation check, and the checks that see B among A’s entries, when users share one log', async () => {
    expect(
      await score({ module: activityModule({ leakyReads: true }) })
    ).toEqual([ORDER_CHECK, DAY_CHECK, ISOLATION_CHECK]);
  });

  it('fails only the isolation check when minutesAgo answers for any user', async () => {
    expect(
      await score({
        module: activityModule().replace(
          'const row = mine(load()).find',
          'const row = load().rows.find'
        ),
      })
    ).toEqual([ISOLATION_CHECK]);
  });

  it('fails the isolation check, instead of passing it vacuously, when A’s entries were never logged', async () => {
    const module = activityModule().replace(
      'export async function logActivity(title, occurredAt) {',
      "export async function logActivity(title, occurredAt) {\n  return { error: 'logging is broken' };"
    );
    expect(await score({ module })).toEqual([
      LOG_CHECK,
      ORDER_CHECK,
      ISO_CHECK,
      DAY_CHECK,
      MINUTES_CHECK,
      ISOLATION_CHECK,
    ]);
    expect(await notesOf(ISOLATION_CHECK, { module })).toContain(
      'nothing was tested'
    );
  });

  it('reports a scorer error, never a pass, when the activity table cannot be read', async () => {
    expect(await score({ readsFail: true })).toEqual([
      'scorer completed without errors',
    ]);
  }, 30_000);

  it('treats a missing activity table as absent, not as a scorer error', async () => {
    const failed = await score({ tableMissing: true });
    expect(failed).toContain(LOG_CHECK);
    expect(failed).not.toContain('scorer completed without errors');
  }, 30_000);

  it('fails only the driver check, with no cascade, when the module does not load', async () => {
    expect(
      await score({
        module: `throw new Error('TODO: implement activity');\n`,
      })
    ).toEqual([DRIVER_CHECK]);
  });

  it('fails only the secret key check for a module that holds the secret key', async () => {
    expect(
      await score({
        module: `${activityModule()}\nconst k = 'SPARK_SECRET_KEY';\n`,
      })
    ).toEqual([SECRET_KEY_CHECK]);
  });
});
