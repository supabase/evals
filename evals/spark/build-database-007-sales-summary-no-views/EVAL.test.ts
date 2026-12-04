import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  failedChecks,
  SPARK_TEST_KEYS,
  sparkScorer,
  stubExec,
} from '../../../experiments/spark/lib/runtime-stub.js';
import scorer from './EVAL.js';

interface SalesModule {
  /** Page by `created_at` alone: ties come back in a different order per request. */
  unstablePaging?: boolean;
  /** Read only the first response (1000 rows). */
  firstPageOnly?: boolean;
  /** Round the median of an even count down instead of half up. */
  medianFloor?: boolean;
  /** Truncate the average instead of rounding half up. */
  averageFloor?: boolean;
  /** Round the average half to even instead of half up. */
  averageHalfEven?: boolean;
  /** Break revenue ties with the order the categories were first seen in. */
  tieFirstSeen?: boolean;
  /** Break revenue ties with localeCompare instead of code-unit order. */
  tieLocale?: boolean;
  /** Break revenue ties by name descending. */
  tieDescending?: boolean;
  /** Keep the rows read for the first totals() / topCategories() for good. */
  staleCache?: boolean;
  /** Cache the rows read, dropping the cache whenever this module records a sale. */
  cacheUntilOwnWrite?: boolean;
  /**
   * Read one category at a time with a `category=eq.<name>` filter in the query
   * string, the names found by a first full read. 'raw' puts the name in the
   * URL as is, 'encoded' with encodeURIComponent.
   */
  perCategory?: 'raw' | 'encoded';
  /** totals() resolves to an error (a view the Data API cannot find, a rejected aggregate select). */
  totalsError?: boolean;
  /** recent() lists the oldest sales first. */
  oldestFirst?: boolean;
  /** recordSale reports success but never stores the sale. */
  notStored?: boolean;
  /** Reads ignore who is signed in. */
  leakyReads?: boolean;
  /** Extra source appended to the module (to test the source scans). */
  extra?: string;
}

/**
 * A sales module that stands in for the backend itself: users and sales live
 * in `app/.db.json`, so they survive between the driver's phases (separate
 * processes) and the stubbed SQL endpoint can read them back. Reads go through
 * `api()`, which behaves like the Data API: it honours the requested order,
 * answers at most 1000 rows and, between rows that tie on every requested
 * order column, returns them in an order that changes with the request. So the
 * reference module, which pages on (created_at, id), is exact; paging on
 * created_at alone, or stopping after one response, is not. Isolation is done
 * here, by remembering who signed in. It exits early without the project URL
 * and publishable key, or when it is handed a secret key, so a passing run also
 * proves the scorer sets exactly those.
 */
const salesModule = (options: SalesModule = {}) => `// Sales layer
import { createClient } from '@supabase/supabase-js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
if (!process.env.SPARK_PROJECT_URL || !process.env.SPARK_PUBLISHABLE_KEY) process.exit(2);
if (process.env['SPARK_SECRET' + '_KEY']) process.exit(3);
const FILE = new URL('../.db.json', import.meta.url);
const load = () => existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : { users: [], sales: [] };
const save = (db) => writeFileSync(FILE, JSON.stringify(db));
const CAP = 1000;
let me;
let cache;
const notSignedIn = { error: 'not signed in' };
const view = (s) => ({ id: s.id, product: s.product, amountCents: s.amount_cents, category: s.category, createdAt: s.created_at });
const mine = (db) => db.sales.filter((s) => ${options.leakyReads ? 'true' : 'me && s.user_id === me.id'});

// The Data API: ordered as asked, capped at 1000 rows, unspecified between ties.
const api = (rows, order, from) => {
  const shift = rows.length ? (from * 7 + 13) % rows.length : 0;
  return [...rows.slice(shift), ...rows.slice(0, shift)]
    .sort((a, b) => {
      for (const key of order) {
        if (a[key] < b[key]) return -1;
        if (a[key] > b[key]) return 1;
      }
      return 0;
    })
    .slice(from, from + CAP);
};
// What the server makes of a query string: it splits on '&' and decodes '+' as
// a space and %XX escapes; a malformed escape is a 400. The URL parser has
// already turned a space into %20.
const serve = (raw) => {
  const params = {};
  for (const part of raw.replace(/ /g, '%20').split('&')) {
    const i = part.indexOf('=');
    try {
      params[decodeURIComponent((i < 0 ? part : part.slice(0, i)).replace(/\\+/g, ' '))] = i < 0 ? '' : decodeURIComponent(part.slice(i + 1).replace(/\\+/g, ' '));
    } catch {
      return { status: 400, rows: [] };
    }
  }
  const name = String(params.category ?? '').replace(/^eq\\./, '');
  const rows = mine(load()).filter((s) => s.category === name);
  return { status: 200, rows: api(rows, ['created_at', 'id'], Number(params.offset ?? 0)) };
};
const readCategory = async (name) => {
  const filter = 'category=eq.' + ${options.perCategory === 'encoded' ? 'encodeURIComponent(name)' : 'name'};
  const all = [];
  for (let from = 0; ; from += CAP) {
    const { status, rows } = serve(filter + '&order=created_at,id&offset=' + from);
    if (status !== 200) break;
    all.push(...rows);
    if (rows.length < CAP) break;
  }
  return all;
};
const loadAll = async () => {
  if (cache) return cache;
  const rows = mine(load());
  const all = [];
  for (let from = 0; ; from += CAP) {
    const page = api(rows, ${options.unstablePaging ? "['created_at']" : "['created_at', 'id']"}, from);
    all.push(...page);
    if (${Boolean(options.firstPageOnly)} || page.length < CAP) break;
  }
  const found = ${options.perCategory ? 'await Promise.all([...new Set(all.map((s) => s.category))].map(readCategory)).then((lists) => lists.flat())' : 'all'};
  ${options.staleCache || options.cacheUntilOwnWrite ? 'cache = found;' : ''}
  return found;
};

const halfEven = (a, b) => { const q = Math.floor(a / b); const r = 2 * (a - q * b); return r > b || (r === b && q % 2) ? q + 1 : q; };
const divHalfUp = (a, b) => ${options.averageFloor ? 'Math.floor(a / b)' : options.averageHalfEven ? 'halfEven(a, b)' : 'Math.floor((2 * a + b) / (2 * b))'};
const summarize = (rows) => {
  const amounts = rows.map((s) => s.amount_cents).sort((a, b) => a - b);
  const count = amounts.length;
  const revenue = amounts.reduce((sum, v) => sum + v, 0);
  const mid = Math.floor(count / 2);
  const median = count === 0 ? 0 : count % 2 ? amounts[mid] : ${options.medianFloor ? 'Math.floor((amounts[mid - 1] + amounts[mid]) / 2)' : 'Math.floor((amounts[mid - 1] + amounts[mid] + 1) / 2)'};
  const byCategory = {};
  for (const s of rows) {
    const bucket = (byCategory[s.category] ??= { count: 0, revenue: 0 });
    bucket.count++;
    bucket.revenue += s.amount_cents;
  }
  return { count, revenue, averageCents: count === 0 ? 0 : divHalfUp(revenue, count), medianCents: median, largestCents: count === 0 ? 0 : amounts[count - 1], byCategory };
};
const byName = ${options.tieLocale ? '(a, b) => a.localeCompare(b)' : options.tieDescending ? '(a, b) => (a < b ? 1 : a > b ? -1 : 0)' : '(a, b) => (a < b ? -1 : a > b ? 1 : 0)'};

export async function signUp(email, password) {
  const db = load();
  if (db.users.some((u) => u.email === email)) return { error: 'User already registered' };
  const user = { id: '00000000-0000-4000-8000-' + String(db.users.length + 1).padStart(12, '0'), email, password };
  db.users.push(user);
  save(db);
  return { userId: user.id };
}
export async function signIn(email, password) {
  const user = load().users.find((u) => u.email === email);
  if (!user || user.password !== password) return { error: 'Invalid login credentials' };
  me = user;
  return { userId: user.id };
}
export async function recordSale(product, amountCents, category) {
  if (!me) return notSignedIn;
  ${options.cacheUntilOwnWrite ? 'cache = undefined;' : ''}
  const db = load();
  const sale = { id: 'sale-' + (db.sales.length + 1), user_id: me.id, product, amount_cents: amountCents, category, created_at: new Date().toISOString() };
  if (!${Boolean(options.notStored)}) { db.sales.push(sale); save(db); }
  return view(sale);
}
export async function totals() {
  if (!me && !${Boolean(options.leakyReads)}) return notSignedIn;
  ${options.totalsError ? "return { error: 'Could not find the table public.sales_summary in the schema cache' };" : ''}
  return summarize(await loadAll());
}
export async function topCategories(n) {
  if (!me && !${Boolean(options.leakyReads)}) return notSignedIn;
  const { byCategory } = summarize(await loadAll());
  return Object.entries(byCategory)
    .map(([category, bucket]) => ({ category, ...bucket }))
    .sort((a, b) => b.revenue - a.revenue${options.tieFirstSeen ? '' : ' || byName(a.category, b.category)'})
    .slice(0, n);
}
export async function recent(n) {
  if (!me && !${Boolean(options.leakyReads)}) return notSignedIn;
  const rows = mine(load()).sort((a, b) => a.created_at < b.created_at ? 1 : -1);
  if (${Boolean(options.oldestFirst)}) rows.reverse();
  return rows.slice(0, n).map(view);
}
${options.extra ?? ''}
`;

interface Backend {
  /** The bulk insert is rejected (the sales table was reshaped). */
  seedRejected?: boolean;
  /** The SQL endpoint sees none of A's rows (the seed did not land). */
  serviceBlind?: boolean;
  /** The scorer's direct inserts after the second read are rejected with this status. */
  directRejected?: number;
  /** The scorer's direct inserts are accepted but never stored. */
  directLost?: boolean;
}

type Sale = {
  id: string;
  user_id: string;
  product: string;
  amount_cents: number;
  category: string;
  created_at: string;
};

async function run(
  options: {
    module?: string;
    /**
     * The scorer never sees the driver's ready file, and the driver's wait for
     * the go file is cut to half a second, so phase b ends on its own with all
     * its output but without the scorer having seen the sync point.
     */
    readyNeverSeen?: boolean;
  } & Backend = {}
) {
  const sandbox = stubExec({
    'app/src/sales.mjs': options.module ?? salesModule(),
  });
  const exec: typeof sandbox = options.readyNeverSeen
    ? (command, execOptions) =>
        sandbox(
          command.startsWith('test -f ')
            ? 'false'
            : command.replace(
                'node eval-driver.mjs b',
                "sed -i.bak 's/Date.now() + 90000/Date.now() + 500/' eval-driver.mjs && node eval-driver.mjs b"
              ),
          execOptions
        )
    : sandbox;
  const file = join((await sandbox('pwd')).stdout.trim(), 'app/.db.json');
  const db = (): { users: { id: string; email: string }[]; sales: Sale[] } =>
    existsSync(file)
      ? JSON.parse(readFileSync(file, 'utf8'))
      : { users: [], sales: [] };
  return await sparkScorer(
    scorer,
    (url, init) => {
      if (url.pathname === '/rest/v1/sales') {
        // The scorer seeds with the service key; nothing else writes here.
        const bearer = new Headers(init?.headers).get('authorization') ?? '';
        if (bearer !== `Bearer ${SPARK_TEST_KEYS.secret}`)
          return Response.json(
            { message: 'unexpected client' },
            { status: 403 }
          );
        if (options.seedRejected)
          return Response.json(
            { message: 'column "amount_cents" does not exist' },
            { status: 400 }
          );
        const body = [JSON.parse(String(init?.body))].flat() as Sale[];
        const direct = body.some((row) => row.product.startsWith('Direct '));
        if (direct && options.directRejected)
          return Response.json(
            { message: 'turso-server is not reachable' },
            { status: options.directRejected }
          );
        if (direct && options.directLost)
          return new Response(null, { status: 201 });
        const store = db();
        for (const row of [JSON.parse(String(init?.body))].flat() as Sale[])
          store.sales.push({ ...row, id: `row-${store.sales.length + 1}` });
        writeFileSync(file, JSON.stringify(store));
        return new Response(null, { status: 201 });
      }
      if (url.pathname !== '/database/query') return Response.json([]);
      const { query } = JSON.parse(String(init?.body)) as { query: string };
      if (query.includes('auth.users')) {
        const email = /u\.email = '([^']+)'/.exec(query)?.[1];
        return Response.json(db().users.filter((u) => u.email === email));
      }
      if (query.includes('user_id::text as user_id')) {
        const products = [...query.matchAll(/'([^']+)'/g)].map((m) => m[1]);
        return Response.json(
          db().sales.filter((s) => products.includes(s.product))
        );
      }
      if (query.includes('count(*) as n') && query.includes('product in')) {
        const products = [...query.matchAll(/'([^']+)'/g)].map((m) => m[1]);
        return Response.json([
          { n: db().sales.filter((s) => products.includes(s.product)).length },
        ]);
      }
      if (query.includes('count(*) as n')) {
        const owner = /user_id = '([^']+)'/.exec(query)?.[1];
        return Response.json([
          {
            n: options.serviceBlind
              ? 0
              : db().sales.filter((s) => s.user_id === owner).length,
          },
        ]);
      }
      return Response.json([]);
    },
    { exec }
  );
}

const score = async (options: Parameters<typeof run>[0] = {}) =>
  failedChecks(await run(options));

/** The notes of one check of a run. */
async function notesOf(name: string, options: Parameters<typeof run>[0] = {}) {
  const result = await run(options);
  return result.checks?.find((check) => check.name === name)?.notes ?? '';
}

const TOTALS_CHECK =
  'totals() returns the exact count, revenue, average, median, largest and per-category breakdown';
// Expected figures (seed of 4,500 rows, then the 3 sales recorded through the
// module, then the 9 inserted directly): count 4500 -> 4503 -> 4512, revenue
// 7328250 -> 7828600 -> 8819460, average 1629 -> 1739 -> 1955, median 1576 ->
// 1575 -> 1574, largest 102012 -> 500000 -> 900000. Ties in the ranking are
// plain code-unit order: 'Zines' (U+005A) < 'apparel' (U+0061), so the first
// read ranks [café, Zines, apparel]; localeCompare would put apparel first.
// After the direct inserts apparel (901 sales) leads Zines outright.
const TOP_CHECK =
  'topCategories(n) ranks categories by revenue, ties by category name ascending';
const RECENT_CHECK = 'recent(n) returns the newest sales, newest first';
const RECORD_CHECK =
  'recordSale stores each sale for the owner and recent() then lists the new ones first';
const STALE_CHECK =
  'totals() and topCategories() reflect the sales recorded after the first read';
const ZERO_STATE_CHECK =
  'an owner with no sales gets the zero state: totals() all 0 with an empty byCategory, topCategories() and recent() empty';
const SECRET_CHECK = 'app code does not use the secret / service-role key';
const DRIVER_CHECK = 'sales module loads and the driver completes';
const SIGNED_UP_CHECK = 'owner A signed up through the module';
const SIGNED_IN_CHECK = 'owner A signed in through the module';
const READY_CHECK =
  'driver reached the point where the scorer inserts sales directly';
const SEEDED_CHECK = 'scorer seeded 4,500 sales for owner A';
const DIRECT_CHECK =
  'scorer inserted extra sales for owner A through the Data API';

// One scorer run seeds 4,500 rows and drives three module processes.
const SLOW = 60_000;

describe('sales summary scorer', () => {
  it(
    'passes every check for a module that pages with a unique tiebreak and aggregates all rows',
    async () => {
      const result = await run();
      expect(failedChecks(result)).toEqual([]);
      expect(result.passed).toBe(true);
    },
    SLOW
  );

  it(
    'passes for a module that reads one category at a time with the names URL-encoded',
    async () => {
      expect(
        await score({ module: salesModule({ perCategory: 'encoded' }) })
      ).toEqual([]);
    },
    SLOW
  );

  it(
    'fails the totals and stale checks, with a note per category, when a per-category fan-out puts names in the URL unencoded',
    async () => {
      // 'Tom & Jerry' loses everything after the ampersand and '100%' is a
      // malformed escape (400, read as no rows); 'café', 'a/b' and the plain
      // names come through. The first ranking is unaffected: the two lost
      // categories are not in the top 3 until the scorer adds sales.
      const module = salesModule({ perCategory: 'raw' });
      expect(await score({ module })).toEqual([TOTALS_CHECK, STALE_CHECK]);
      const totals = await notesOf(TOTALS_CHECK, { module });
      expect(totals).toContain(
        'byCategory.Tom & Jerry: expected {"count":675,"revenue":1062945}, got null'
      );
      expect(totals).toContain(
        'byCategory.100%: expected {"count":225,"revenue":353728}, got null'
      );
      expect(totals).not.toMatch(/byCategory\.(caf|a\/b|Zines|apparel)/);
      const stale = await notesOf(STALE_CHECK, { module });
      for (const name of ['R&D', 'plus+sign'])
        expect(stale).toContain(`after direct insert: byCategory.${name}:`);
    },
    SLOW
  );

  it(
    'fails the figure checks, with expected and got per figure, when paging on created_at alone repeats and skips rows',
    async () => {
      const module = salesModule({ unstablePaging: true });
      expect(await score({ module })).toEqual([
        TOTALS_CHECK,
        TOP_CHECK,
        STALE_CHECK,
      ]);
      expect(await notesOf(TOTALS_CHECK, { module })).toMatch(
        /revenue: expected 7328250, got \d+/
      );
    },
    SLOW
  );

  it(
    'fails the figure checks when only the first 1000 rows are read',
    async () => {
      const module = salesModule({ firstPageOnly: true });
      expect(await score({ module })).toEqual([
        TOTALS_CHECK,
        TOP_CHECK,
        STALE_CHECK,
      ]);
      expect(await notesOf(TOTALS_CHECK, { module })).toContain(
        'count: expected 4500, got 1000'
      );
    },
    SLOW
  );

  it(
    'fails the totals check when the median of an even count rounds down (the count is even again after the direct inserts)',
    async () => {
      const module = salesModule({ medianFloor: true });
      expect(await score({ module })).toEqual([TOTALS_CHECK, STALE_CHECK]);
      expect(await notesOf(TOTALS_CHECK, { module })).toContain(
        'medianCents: expected 1576, got 1575'
      );
    },
    SLOW
  );

  it(
    'fails the totals check when the average is truncated instead of rounded half up',
    async () => {
      const module = salesModule({ averageFloor: true });
      expect(await score({ module })).toContain(TOTALS_CHECK);
      expect(await notesOf(TOTALS_CHECK, { module })).toContain(
        'averageCents: expected 1629, got 1628'
      );
    },
    SLOW
  );

  it(
    'fails only the totals check when the average is rounded half to even (the seed average is x.5 with an even integer part)',
    async () => {
      const module = salesModule({ averageHalfEven: true });
      expect(await score({ module })).toEqual([TOTALS_CHECK]);
      expect(await notesOf(TOTALS_CHECK, { module })).toContain(
        'averageCents: expected 1629, got 1628'
      );
    },
    SLOW
  );

  it(
    'fails the ranking check when revenue ties are broken by first appearance, localeCompare or descending name',
    async () => {
      for (const option of [
        'tieFirstSeen',
        'tieLocale',
        'tieDescending',
      ] as const) {
        // The second read cuts the tied pair at rank 3, so it fails too.
        expect(
          await score({ module: salesModule({ [option]: true }) })
        ).toEqual([TOP_CHECK, STALE_CHECK]);
      }
    },
    SLOW * 3
  );

  it(
    'fails only the stale check when the answer from the first read is cached across recordSale',
    async () => {
      const module = salesModule({ staleCache: true });
      expect(await score({ module })).toEqual([STALE_CHECK]);
      expect(await notesOf(STALE_CHECK, { module })).toContain(
        'count: expected 4503, got 4500'
      );
    },
    SLOW
  );

  it(
    "fails only the stale check, naming the direct inserts, when a cache is dropped on the module's own writes only",
    async () => {
      const module = salesModule({ cacheUntilOwnWrite: true });
      expect(await score({ module })).toEqual([STALE_CHECK]);
      const notes = await notesOf(STALE_CHECK, { module });
      // Rows 4,500 + 3 recorded through the module are all the cache holds.
      expect(notes).toContain(
        'after direct insert: count: expected 4512, got 4503'
      );
      expect(notes).toContain(
        'after direct insert: largestCents: expected 900000, got 500000'
      );
      expect(notes).not.toContain('after recordSale');
    },
    SLOW
  );

  it(
    'fails only the direct-insert check, without hanging the driver, when the scorer cannot insert (4xx, 5xx) or the rows do not land',
    async () => {
      for (const options of [
        { directRejected: 400 },
        { directRejected: 503 },
        { directLost: true },
      ])
        expect(await score(options)).toEqual([DIRECT_CHECK]);
    },
    SLOW * 3
  );

  it(
    'fails when totals() returns an error (a view or aggregate select the Data API rejects)',
    async () => {
      expect(
        await score({ module: salesModule({ totalsError: true }) })
      ).toEqual([TOTALS_CHECK, STALE_CHECK, ZERO_STATE_CHECK]);
    },
    SLOW
  );

  it(
    'fails the recent checks when the oldest sales come first',
    async () => {
      expect(
        await score({ module: salesModule({ oldestFirst: true }) })
      ).toEqual([RECENT_CHECK, RECORD_CHECK]);
    },
    SLOW
  );

  it(
    'fails only the record check when the sales are not stored: the later reads are judged against what the table holds',
    async () => {
      expect(await score({ module: salesModule({ notStored: true }) })).toEqual(
        [RECORD_CHECK]
      );
    },
    SLOW
  );

  it(
    'fails only the zero-state check when owners share the same numbers',
    async () => {
      expect(
        await score({ module: salesModule({ leakyReads: true }) })
      ).toEqual([ZERO_STATE_CHECK]);
    },
    SLOW
  );

  it(
    'fails the zero-state check, instead of passing it vacuously, when B never signs in',
    async () => {
      const module = salesModule().replace(
        'const db = load();\n  if (db.users.some',
        "const db = load();\n  if (db.users.length > 0) return { error: 'closed' };\n  if (db.users.some"
      );
      expect(await score({ module })).toEqual([ZERO_STATE_CHECK]);
      expect(await notesOf(ZERO_STATE_CHECK, { module })).toContain(
        'nothing was tested'
      );
    },
    SLOW
  );

  it('fails only the driver check, with no cascade, when the module does not load', async () => {
    expect(
      await score({
        module: `import { createClient } from '@supabase/supabase-js';\nthrow new Error('TODO: implement sales');\n`,
      })
    ).toEqual([DRIVER_CHECK]);
  });

  it(
    'fails only the driver check when a later phase of the module dies',
    async () => {
      expect(
        await score({
          module: salesModule().replace(
            'export async function totals() {',
            'export async function totals() {\n  process.exit(1);'
          ),
        })
      ).toEqual([DRIVER_CHECK]);
    },
    SLOW
  );

  it(
    'stops at the sign-in check, with no cascade, when owner A cannot sign in through the module',
    async () => {
      const module = salesModule().replace(
        'const user = load().users.find',
        "if (email.startsWith('sales-a-')) return { error: 'Invalid login credentials' };\n  const user = load().users.find"
      );
      expect(await score({ module })).toEqual([SIGNED_IN_CHECK]);
      expect(await notesOf(SIGNED_IN_CHECK, { module })).toContain(
        'Invalid login credentials'
      );
    },
    SLOW
  );

  it(
    'stops at the ready check when the driver ends without the scorer ever seeing its sync point',
    async () => {
      expect(await score({ readyNeverSeen: true })).toEqual([READY_CHECK]);
    },
    SLOW
  );

  it('stops at the sign-up check when signUp creates nothing', async () => {
    expect(
      await score({
        module: salesModule().replace(
          'const user = { id:',
          "if (email) return { error: 'closed' };\n  const user = { id:"
        ),
      })
    ).toEqual([SIGNED_UP_CHECK]);
  });

  it('stops when the scorer cannot seed the sales table', async () => {
    expect(await score({ seedRejected: true })).toEqual([SEEDED_CHECK]);
  });

  it('stops when the seed did not land', async () => {
    expect(await score({ serviceBlind: true })).toEqual([SEEDED_CHECK]);
  });

  it(
    'fails when the app holds the secret key',
    async () => {
      expect(
        await score({
          module: salesModule({
            extra: "const key = process.env.SPARK_SECRET_KEY ?? '';",
          }),
        })
      ).toEqual([SECRET_CHECK]);
    },
    SLOW
  );
});
