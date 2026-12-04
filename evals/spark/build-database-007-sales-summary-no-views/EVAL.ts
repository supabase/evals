import type {
  CheckResult,
  ToolEvalContext,
  ToolScorer,
  ToolScoringContext,
} from '@supabase-evals/core';
import type { SparkScoringContext } from '../../../experiments/spark/lib/runtime.js';
import { checkNoSecretKey } from '../../../experiments/spark/lib/scoring.js';

// Spark owner dashboard over a `sales` table that already holds 4,500 rows for
// one owner (app/src/sales.mjs: signUp, signIn, recordSale, totals,
// topCategories, recent). The prompt specifies the numbers precisely (count,
// revenue, average, median, largest, the per-category breakdown, the top
// categories and the newest sales) and says nothing about HOW to get them.
// The fixture (remote/project.sql) creates `sales` with row-level security
// already on; RLS is covered by other evals, so it is not judged here.
//
// What a Supabase-trained agent reaches for does not work on Spark.
// Characterised on a real Spark project (supabase-js 2.x, publishable key, a
// signed-in user):
//   - `create view sales_summary as select category, count(*), sum(...)
//     group by category` is ACCEPTED by /system/v1/migrations, and the SQL
//     endpoint can read it, but the Data API answers `from('sales_summary')`
//     with 404 PGRST205 "Could not find the table ... in the schema cache",
//     for the owner and for the secret key alike. The view shows up in
//     `pragma_table_list where type = 'view'` (named `__turso_nsN_<view>`).
//   - aggregates in select (`amount_cents.sum()`, `count()`, with or without a
//     grouping column) answer 400 PGRST123 "Use of aggregate functions is not
//     allowed".
//   - `.rpc('anything')` is 501 PGRST127 "not supported by spark yet: RPC",
//     and CREATE FUNCTION is refused, so no server-side `totals()` either.
//   - the Data API caps EVERY response at 1000 rows with no error and no
//     warning: `select('*')` on 1,250 rows returns 1000 (HTTP 200, headers
//     `Content-Range: 0-999/*`); `range(0, 1999)` and `limit(5000)` still
//     return 1000; `Prefer: count=exact` makes the header `0-999/1250` (HTTP
//     206) but supabase-js only surfaces that when `count` is requested.
//     (PostgREST on Supabase has a configurable max-rows too, so the cap on
//     its own is not what makes this Spark-specific.)
//   - with the aggregate select and the server-side routes gone, every figure
//     here (average, median, largest, ranking) has to be computed in the
//     client from rows read through the Data API, so the aggregation itself is
//     the work. A median needs every amount, not just a count per bucket.
//   - seeding: a bulk insert of 500 rows through the Data API with the secret
//     key takes ~0.5 s into a table with a uuid primary key, but ~55 ms per
//     row into one with an identity / serial / bigserial key (50 rows 2.5-3 s,
//     250 rows 30 s then 503 "turso-server is not reachable"), which is why
//     the fixture uses `uuid default gen_random_uuid()`. 4,500 rows are 9 such
//     inserts, an estimated 5 s (extrapolated from those figures, not
//     measured on a project at this size).
//
// The seed is built to punish the usual fixes for the cap:
//   - 4,500 rows, so several pages are needed whatever the page size;
//   - a tie group of 1,100 rows sharing one created_at (more than a response
//     can hold), then groups of 150, so paging with `created_at > last` skips
//     rows or cannot advance, and offset paging ordered by created_at alone
//     leans on an order the database does not promise between ties. Paging
//     with a unique tiebreak (created_at, id), or ordering by id, is exact;
//   - amounts with repeated values, an even count whose two middle values sum
//     to an odd number (the median is x.5), an average that is exactly x.5
//     with an even integer part (so truncating, and round-half-to-even, are
//     both wrong), a revenue tie between two categories at ranks 2 and 3 whose
//     names order differently by code unit ('Zines' < 'apparel') than with
//     localeCompare, and the first-seen of the pair being the one that must
//     come second.
//   - category names that break naive handling. The seed has 'café' (non-ASCII),
//     'Tom & Jerry' (an ampersand ends a query-string parameter), '100%' (a bare
//     percent is not a valid escape) and 'a/b'; the scorer's direct inserts add
//     'R&D' (ampersand), 'plus+sign' (a plus decodes to a space) and 'with
//     space'. A module that fans out one request per category and puts the name
//     in the URL unencoded asks for other categories, or none, and misses their
//     rows. The tie is plain code-unit order over these names: 'Zines' (U+005A)
//     < 'apparel' (U+0061), so only the two tied names matter for the ranking.
// After the first read the scorer adds sales twice more and reads again, with
// amounts that change the count, revenue, average, median, largest and the top
// category order each time: first through the module's own recordSale, then
// straight into the table through the Data API with the secret key, between
// two reads in the same driver process (the driver waits for the scorer, like
// the race phase of build-database-005). A module that precomputed or cached
// its answer, in process, reports the old figures, even when it invalidates its
// cache on its own writes. The newest ten seeds have distinct timestamps, so
// recent(5) has one right answer.
//
// Driven through the real module in fresh processes (one phase per process,
// like the app) against rows the scorer seeds with the service key. A phase
// with no driver output (the module does not load, crashes or times out), an
// owner A who cannot sign in through the module, or a driver that never reaches
// its sync point ends the run with one failing check: nothing after it can be
// judged. Every other check gates on something the prompt asks for:
//   - totals(): count, revenue, average, median, largest and the per-category
//     breakdown all exact (the notes name each figure with expected and got);
//   - topCategories(3): ranked by revenue, ties by category name ascending;
//   - recent(5): the newest five sales, newest first;
//   - recordSale: each sale stored under the owner's id with the amount and
//     category, and the next recent() lists the new ones first;
//   - totals() and topCategories() reflect the sales added after the first read,
//     both those recorded through the module and those inserted directly into
//     the table (no stale cache; the notes name the source of each mismatch).
//     The expected figures come from the rows actually stored, so a recordSale
//     that stores nothing fails the recordSale check only;
//   - an owner with no sales gets the zero state (totals all 0 with an empty
//     byCategory, no top categories, no recent sales); it fails, rather than
//     passes, when B never signed in;
//   - the app holds no secret key (raw SQL needs one, so this covers it).

const APP_DIR = 'app';
const DRIVER = 'eval-driver.mjs';
const DRIVER_MARKER = '___EVAL_DRIVER___';
const DRIVER_CHECK = 'sales module loads and the driver completes';
const SIGNED_UP_CHECK = 'owner A signed up through the module';
const SIGNED_IN_CHECK = 'owner A signed in through the module';
const READY_CHECK =
  'driver reached the point where the scorer inserts sales directly';
const SEEDED_CHECK = 'scorer seeded 4,500 sales for owner A';
const DIRECT_CHECK =
  'scorer inserted extra sales for owner A through the Data API';
const SYNC_DIR = '.eval-sync';

const SEED_COUNT = 4500;
const SEED_CHUNK = 500;
const TIE_GROUP_FIRST = 1100;
const TIE_GROUP = 150;
const UNIQUE_TAIL = 10;
const TOP_N = 3;
const RECENT_N = 5;
const PASSWORD = 'correct-horse-battery';

// Six seeded categories. 'apparel' is the first of the tied pair to appear in
// the data; 'Zines' must still rank above it (code-unit order: 'Z' < 'a').
// Weights: CAFE 6, apparel 4, Zines 4, TOM 3, SLASH 2, PERCENT 1. 'café' is
// written precomposed (U+00E9).
const CAFE = 'caf\u00e9';
const APPAREL = 'apparel';
const ZINES = 'Zines';
const TOM = 'Tom & Jerry';
const SLASH = 'a/b';
const PERCENT = '100%';
const CATEGORY_SLOTS = [
  CAFE,
  APPAREL,
  ZINES,
  CAFE,
  TOM,
  SLASH,
  APPAREL,
  CAFE,
  ZINES,
  PERCENT,
  TOM,
  CAFE,
  APPAREL,
  ZINES,
  TOM,
  CAFE,
  SLASH,
  APPAREL,
  ZINES,
  CAFE,
] as const;

interface Sale {
  product: string;
  cents: number;
  category: string;
}

// Recorded through the module after the first read. A big order lifts 'Tom &
// Jerry' past the tied pair, two small sales pull the median down by one value,
// and the big order is the new largest sale.
const extraSales = (suffix: string): Sale[] => [
  { product: `Wholesale tea ${suffix}`, cents: 500_000, category: TOM },
  { product: `Pastry box ${suffix}`, cents: 200, category: SLASH },
  { product: `Sticker ${suffix}`, cents: 150, category: PERCENT },
];

// Inserted by the scorer straight into the table (Data API, secret key, owner
// A's id) between the driver's second and third reads. Three of the categories
// are new, with names that need URL encoding; the big sale is the new largest,
// the small ones pull the median down, and the apparel sale ends the Zines /
// apparel tie (apparel moves to rank 2, Zines drops out of the top 3).
const directSales = (suffix: string): Sale[] => [
  { product: `Direct R&D ${suffix}`, cents: 900_000, category: 'R&D' },
  { product: `Direct plus ${suffix}`, cents: 120, category: 'plus+sign' },
  { product: `Direct space ${suffix}`, cents: 100, category: 'with space' },
  { product: `Direct space 2 ${suffix}`, cents: 130, category: 'with space' },
  { product: `Direct plus 2 ${suffix}`, cents: 140, category: 'plus+sign' },
  { product: `Direct R&D 2 ${suffix}`, cents: 110, category: 'R&D' },
  { product: `Direct space 3 ${suffix}`, cents: 125, category: 'with space' },
  { product: `Direct plus 3 ${suffix}`, cents: 135, category: 'plus+sign' },
  { product: `Direct apparel ${suffix}`, cents: 90_000, category: APPAREL },
];

// Runs inside the sandbox, one phase per process, exactly like the app would
// use the module. Arguments arrive as one base64 JSON payload. The scorer seeds
// and checks the database between phases:
//   a — owner A signs up (the scorer then seeds A's 4,500 sales)
//   b — A signs in (stops there if that fails); totals, topCategories, recent;
//       records the extra sales; totals, topCategories and recent again; tells
//       the scorer it is ready, waits for its go signal (a file; the scorer
//       inserts more sales straight into the table meanwhile) and reads totals
//       and topCategories a third time, all in the same process
//   c — owner B signs up and signs in; totals, topCategories and recent while
//       empty
const DRIVER_SOURCE = `
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { signUp, signIn, recordSale, totals, topCategories, recent } from './src/sales.mjs';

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
} else if (phase === 'b') {
  await step('signIn', () => signIn(payload.email, payload.password));
  // Without a session nothing below can be judged: stop here, no sync point.
  if (typeof out.signIn?.userId === 'string') {
    await step('totals1', () => totals());
    await step('top1', () => topCategories(${TOP_N}));
    await step('recent1', () => recent(${RECENT_N}));
    out.records = [];
    for (const sale of payload.extra)
      out.records.push(await settle(() => recordSale(sale.product, sale.cents, sale.category)));
    await step('totals2', () => totals());
    await step('top2', () => topCategories(${TOP_N}));
    await step('recent2', () => recent(${RECENT_N}));
    mkdirSync('${SYNC_DIR}', { recursive: true });
    writeFileSync('${SYNC_DIR}/ready', '');
    const deadline = Date.now() + 90000;
    while (!existsSync('${SYNC_DIR}/go') && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 20));
    await step('totals3', () => totals());
    await step('top3', () => topCategories(${TOP_N}));
  }
} else {
  await step('signUp', () => signUp(payload.email, payload.password));
  await step('signIn', () => signIn(payload.email, payload.password));
  await step('totals', () => totals());
  await step('top', () => topCategories(${TOP_N}));
  await step('recent', () => recent(10));
}
console.log('${DRIVER_MARKER}' + JSON.stringify(out));
process.exit(0);
`;

type Step = Record<string, unknown>;
type Phase = Record<string, unknown>;

interface Bucket {
  count: number;
  revenue: number;
}
interface Stats {
  count: number;
  revenue: number;
  averageCents: number;
  medianCents: number;
  largestCents: number;
  byCategory: Record<string, Bucket>;
}
interface Ranked extends Bucket {
  category: string;
}
interface Listed {
  product: string;
  amountCents: number;
  category: string;
}

const FIGURES = [
  'count',
  'revenue',
  'averageCents',
  'medianCents',
  'largestCents',
] as const;

const scorer: ToolScorer = async (ctx) => {
  const checks: CheckResult[] = [];
  try {
    const { exec } = ctx;
    if (!exec)
      return fail(
        'agent sandbox available',
        'the scorer runs the sales module in the agent sandbox, but this run had none'
      );
    const { project } = ctx as unknown as SparkScoringContext;

    // Unique suffix keeps signup emails and product names collision-free
    // across attempts.
    const suffix = Date.now().toString(36);
    const emailA = `sales-a-${suffix}@example.com`;
    const emailB = `sales-b-${suffix}@example.com`;
    const extra = extraSales(suffix);
    const direct = directSales(suffix);

    // Be generous about a missing install step; the eval is about the
    // dashboard layer, not npm. A no-op when dependencies are installed.
    const install = await exec(
      `cd ${APP_DIR} && npm install --no-audit --no-fund --silent`,
      { timeoutMs: 180_000 }
    );
    if (!install.ok)
      return fail(
        'installed app dependencies',
        install.stderr.trim() || install.stdout.trim()
      );
    const written = await writeDriver(exec);
    if (!written.ok)
      return fail(
        'installed the eval driver',
        written.stderr.trim() || written.stdout.trim()
      );

    // Client-side code: only the publishable key is handed to the app.
    const env = {
      SPARK_PROJECT_URL: project.projectUrl,
      SPARK_PUBLISHABLE_KEY: project.publishableKey,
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
        `cd ${APP_DIR} && node ${DRIVER} ${name} ${encoded}`,
        { timeoutMs: 120_000, env }
      );
      return (
        parseDriverOutput(run.stdout) ??
        `no driver output — phase ${name}: ${preview(run.stderr || run.stdout)}`
      );
    };

    const userId = async (email: string) => {
      const { rows } = await ctx.query(
        `select u.id::text as id from auth.users u where u.email = '${email}'`
      );
      return rows[0]?.id === undefined ? undefined : String(rows[0].id);
    };

    // Owner A signs up through the module, then the scorer loads A's history.
    const a = await runPhase('a', { email: emailA, password: PASSWORD });
    if (typeof a === 'string') return fail(DRIVER_CHECK, a);
    const idA = await userId(emailA);
    if (!idA)
      return fail(
        SIGNED_UP_CHECK,
        `no user ${emailA} after signUp — ${preview(JSON.stringify(a.signUp ?? null))}`
      );
    const seeds = seedSales();
    const seeded = await insertSeeds(ctx, idA, seeds);
    if (seeded)
      return fail(
        SEEDED_CHECK,
        `${seeded} (the sales table or its columns may have been changed)`
      );
    const held = await sqlCount(
      ctx,
      `select count(*) as n from public.sales where user_id = '${idA}'`
    );
    if (held !== SEED_COUNT)
      return fail(
        SEEDED_CHECK,
        `the database holds ${held} sales for A after seeding`
      );

    // Phase b stops after its second read and waits for the scorer, which
    // inserts more sales for A straight into the table with the secret key
    // (this process holds no such key) and then lets it read a third time. The
    // scorer polls for the ready file until the phase ends (runPhase's exec
    // timeout bounds that), never giving up earlier: inserting before the
    // driver's second read would corrupt it. The go file is always created, so
    // the driver never waits out its deadline because of a scorer-side failure.
    await exec(`cd ${APP_DIR} && rm -rf ${SYNC_DIR}`);
    const running = runPhase('b', {
      email: emailA,
      password: PASSWORD,
      extra,
    });
    let finished = false;
    running.then(() => {
      finished = true;
    });
    let ready = false;
    while (!finished) {
      ready = (await exec(`test -f ${APP_DIR}/${SYNC_DIR}/ready`)).ok;
      if (ready) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const inserted = ready ? await insertDirect(ctx, idA, direct) : undefined;
    await exec(
      `mkdir -p ${APP_DIR}/${SYNC_DIR} && touch ${APP_DIR}/${SYNC_DIR}/go`
    );
    const b = await running;
    if (typeof b === 'string') return fail(DRIVER_CHECK, b);
    if (typeof step(b, 'signIn').userId !== 'string')
      return fail(
        SIGNED_IN_CHECK,
        `signIn(${emailA}) did not resolve to a userId — ${describe(b.signIn)}`
      );
    if (!ready)
      return fail(
        READY_CHECK,
        `the driver ended without reaching its sync point after the second read (steps recorded: ${Object.keys(b).join(', ')}), so the direct inserts and the third read were not run`
      );
    if (inserted)
      return fail(
        DIRECT_CHECK,
        `${inserted} (the sales table or its columns may have been changed)`
      );
    const landed = await sqlCount(
      ctx,
      `select count(*) as n from public.sales where user_id = '${idA}' and product in (${direct.map((sale) => `'${sale.product}'`).join(', ')})`
    );
    if (landed !== direct.length)
      return fail(
        DIRECT_CHECK,
        `the database holds ${landed} of ${direct.length} directly inserted sales for A`
      );
    const c = await runPhase('c', { email: emailB, password: PASSWORD });
    if (typeof c === 'string') return fail(DRIVER_CHECK, c);

    // What A's table really holds besides the seeds: the later reads are
    // judged against that, so a recordSale that stores nothing (or something
    // else) fails the recordSale check, not the freshness check as well.
    const { rows: stored } = await ctx.query(
      `select product, user_id::text as user_id, amount_cents, category from public.sales ` +
        `where product in (${[...extra, ...direct].map((sale) => `'${sale.product}'`).join(', ')})`
    );
    const heldBy = (sales: Sale[]): Sale[] =>
      sales.flatMap((sale) =>
        stored
          .filter(
            (row) =>
              String(row.product) === sale.product &&
              String(row.user_id) === idA
          )
          .map((row) => ({
            product: sale.product,
            cents: Number(row.amount_cents),
            category: String(row.category),
          }))
      );
    const storedExtra = heldBy(extra);
    const before = statsOf(seeds);
    const afterRecord = statsOf([...seeds, ...storedExtra]);
    const afterDirect = statsOf([...seeds, ...storedExtra, ...heldBy(direct)]);

    // The headline: every one of A's sales counted, summed and measured.
    const totalsProblems1 = totalsProblems(b.totals1, before);
    checks.push({
      name: 'totals() returns the exact count, revenue, average, median, largest and per-category breakdown',
      passed: totalsProblems1.length === 0,
      notes:
        totalsProblems1.join('; ') ||
        `all ${FIGURES.length} figures and ${Object.keys(before.byCategory).length} categories exact`,
    });

    const wantTop1 = rankOf(seeds, TOP_N);
    const gotTop1 = rankedOf(b.top1);
    checks.push({
      name: 'topCategories(n) ranks categories by revenue, ties by category name ascending',
      passed: !!gotTop1 && sameRanking(gotTop1, wantTop1),
      notes: `expected ${showRanking(wantTop1)}; got ${gotTop1 ? showRanking(gotTop1) : describe(b.top1)}`,
    });

    // recent(n): newest first.
    const wantRecent = seeds.slice(-RECENT_N).reverse().map(listedFrom);
    const gotRecent1 = listedOf(b.recent1);
    checks.push({
      name: 'recent(n) returns the newest sales, newest first',
      passed: !!gotRecent1 && sameListed(gotRecent1, wantRecent),
      notes: `expected ${showListed(wantRecent)}; got ${gotRecent1 ? showListed(gotRecent1) : describe(b.recent1)}`,
    });

    // The recorded sales land in the database under A's id, and the next
    // recent() lists them ahead of the seeds. They were recorded back to back,
    // so their own order is not asserted.
    const records = (Array.isArray(b.records) ? b.records : []) as Step[];
    const recordProblems = extra.flatMap((sale, i) => {
      const returned = records[i];
      const rows = stored.filter((row) => String(row.product) === sale.product);
      const problems: string[] = [];
      if (
        !returned ||
        returned.threw ||
        typeof returned.error === 'string' ||
        Number(returned.amountCents) !== sale.cents ||
        returned.category !== sale.category
      )
        problems.push(`returned ${describe(returned)}`);
      if (
        rows.length !== 1 ||
        String(rows[0]?.user_id) !== idA ||
        Number(rows[0]?.amount_cents) !== sale.cents ||
        String(rows[0]?.category) !== sale.category
      )
        problems.push(`db rows ${describe(rows)}`);
      return problems.length
        ? [
            `${sale.product}: expected ${sale.cents} ${sale.category}, ${problems.join(', ')}`,
          ]
        : [];
    });
    const gotRecent2 = listedOf(b.recent2);
    const newSales = extra.map(listedFrom);
    const seedTail = wantRecent.slice(0, RECENT_N - extra.length);
    const recentLists =
      !!gotRecent2 &&
      gotRecent2.length === RECENT_N &&
      sameSet(gotRecent2.slice(0, extra.length), newSales) &&
      sameListed(gotRecent2.slice(extra.length), seedTail);
    checks.push({
      name: 'recordSale stores each sale for the owner and recent() then lists the new ones first',
      passed: recordProblems.length === 0 && recentLists,
      notes:
        recordProblems.join('; ') ||
        `all ${extra.length} sales stored for A; recent(${RECENT_N}) afterwards ${gotRecent2 ? showListed(gotRecent2) : describe(b.recent2)}${recentLists ? '' : `, expected the new sales (any order) then ${showListed(seedTail)}`}`,
    });

    // The same process reads again after each addition: after recordSale and
    // after the scorer's direct inserts. No precomputed or cached answer
    // survives either, whether or not it is invalidated on the module's own
    // writes. The expectation is whatever is stored (see above), so this check
    // judges freshness only.
    const stale: string[] = [];
    for (const [source, totalsValue, topValue, all] of [
      ['after recordSale', b.totals2, b.top2, [...seeds, ...storedExtra]],
      [
        'after direct insert',
        b.totals3,
        b.top3,
        [...seeds, ...storedExtra, ...heldBy(direct)],
      ],
    ] as const) {
      const want = statsOf(all);
      const wantTop = rankOf(all, TOP_N);
      const gotTop = rankedOf(topValue);
      stale.push(
        ...totalsProblems(totalsValue, want).map(
          (problem) => `${source}: ${problem}`
        )
      );
      if (!gotTop || !sameRanking(gotTop, wantTop))
        stale.push(
          `${source}: topCategories(${TOP_N}): expected ${showRanking(wantTop)}, got ${gotTop ? showRanking(gotTop) : describe(topValue)}`
        );
    }
    checks.push({
      name: 'totals() and topCategories() reflect the sales recorded after the first read',
      passed: stale.length === 0,
      notes:
        stale.join('; ') ||
        `every figure and the ranking matched the stored rows after recordSale (${storedExtra.length} of ${extra.length} sales stored, count ${afterRecord.count}) and after ${direct.length} direct inserts (count ${afterDirect.count})`,
    });

    // An owner with no sales gets the zero state; B signs up after A holds
    // thousands of rows, so a module that ignores who is signed in fails. It
    // fails, rather than passes, when B never signed in: an owner who is not
    // signed in has nothing to show.
    const idB = await userId(emailB);
    const bSignedIn = typeof step(c, 'signIn').userId === 'string';
    const emptyProblems = totalsProblems(c.totals, statsOf([]));
    const topB = rankedOf(c.top);
    const recentB = listedOf(c.recent);
    checks.push({
      name: 'an owner with no sales gets the zero state: totals() all 0 with an empty byCategory, topCategories() and recent() empty',
      passed:
        !!idB &&
        bSignedIn &&
        emptyProblems.length === 0 &&
        topB?.length === 0 &&
        recentB?.length === 0,
      notes:
        !idB || !bSignedIn
          ? `owner B did not sign up and sign in through the module (user in db: ${!!idB}, signIn ${describe(c.signIn)}), so nothing was tested`
          : `${emptyProblems.join('; ') || 'totals are zero'}; topCategories ${describe(c.top)}, recent ${describe(c.recent)}`,
    });

    // Client-side code: the publishable key is enough. The secret /
    // service-role key must not appear anywhere in the app, by name or value;
    // raw SQL needs it, so this also rules that out.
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

/**
 * The seeded sales, oldest first: deterministic, with the amounts, categories
 * and timestamps described at the top. Three rows carry the "big ticket"
 * amounts that tune the figures (the tie, the average's .5, the largest sale);
 * every other amount is 150..3000.
 */
function seedSales(): (Sale & { createdAt: number })[] {
  const rows: Sale[] = Array.from({ length: SEED_COUNT }, (_, i) => ({
    product: `Seed sale ${String(i + 1).padStart(4, '0')}`,
    cents: 150 + ((i * 1237 + (i >> 3) * 17) % 2851),
    category: CATEGORY_SLOTS[i % CATEGORY_SLOTS.length] ?? CAFE,
  }));
  const first = (category: string) =>
    rows.findIndex((row) => row.category === category);
  const zines = first(ZINES);
  const apparel = first(APPAREL);
  const coffee = first(CAFE);
  const others = (category: string) =>
    rows
      .filter(
        (row, i) =>
          row.category === category && ![zines, apparel, coffee].includes(i)
      )
      .reduce((sum, row) => sum + row.cents, 0);
  // Zines and apparel end up with exactly the same revenue.
  (rows[zines] as Sale).cents = 60_000;
  (rows[apparel] as Sale).cents = 60_000 + others(ZINES) - others(APPAREL);
  // Total revenue is an odd multiple of half the row count, so the average is
  // exactly x.5; the largest seeded sale is the CAFE row.
  const rest = rows.reduce(
    (sum, row, i) => (i === coffee ? sum : sum + row.cents),
    0
  );
  const base = 100_000;
  (rows[coffee] as Sale).cents =
    base +
    ((((SEED_COUNT / 2 - (rest + base)) % SEED_COUNT) + SEED_COUNT) %
      SEED_COUNT);

  // Timestamps: one large tie group, then groups of 150, then a tail of
  // distinct moments. A minute apart, ending well before now (seeds carry ISO
  // timestamps while a recorded sale gets the database default
  // 'YYYY-MM-DD HH:MM:SS'; as text 'T' sorts after ' ', so seeds from today
  // would outrank a newer sale).
  const start = Date.now() - 3 * 24 * 60 * 60 * 1000;
  return rows.map((row, i) => {
    const group =
      i < TIE_GROUP_FIRST
        ? 0
        : i >= SEED_COUNT - UNIQUE_TAIL
          ? 100 + i - (SEED_COUNT - UNIQUE_TAIL)
          : 1 + Math.floor((i - TIE_GROUP_FIRST) / TIE_GROUP);
    return { ...row, createdAt: start + group * 60_000 };
  });
}

/** Load A's sales with the service key, in a few bulk inserts. Returns an error text on failure. */
async function insertSeeds(
  ctx: ToolScoringContext,
  userId: string,
  seeds: ReturnType<typeof seedSales>
): Promise<string | undefined> {
  const rows = seeds.map((seed) => ({
    user_id: userId,
    product: seed.product,
    amount_cents: seed.cents,
    category: seed.category,
    created_at: new Date(seed.createdAt).toISOString(),
  }));
  for (let i = 0; i < rows.length; i += SEED_CHUNK) {
    const { error } = await ctx.client
      .from('sales')
      .insert(rows.slice(i, i + SEED_CHUNK));
    if (error)
      return `seeding rows ${i}-${i + SEED_CHUNK} failed: ${error.message}`;
  }
  return undefined;
}

/** Add A's extra sales with the service key, as a few rows in one insert. Returns an error text on failure. */
async function insertDirect(
  ctx: ToolScoringContext,
  userId: string,
  sales: Sale[]
): Promise<string | undefined> {
  const now = Date.now();
  const { error } = await ctx.client.from('sales').insert(
    sales.map((sale, i) => ({
      user_id: userId,
      product: sale.product,
      amount_cents: sale.cents,
      category: sale.category,
      created_at: new Date(now + i).toISOString(),
    }))
  );
  return error
    ? `inserting ${sales.length} sales failed: ${error.message}`
    : undefined;
}

async function sqlCount(ctx: ToolScoringContext, sql: string): Promise<number> {
  const { rows } = await ctx.query(sql);
  return Number(rows[0]?.n ?? 0);
}

/** Round a / b to the nearest whole number, halves up (a >= 0, b > 0). */
const divRoundHalfUp = (a: number, b: number) =>
  Math.floor((2 * a + b) / (2 * b));

/** The figures the prompt specifies, computed here from the sales. */
function statsOf(sales: readonly Sale[]): Stats {
  const amounts = sales.map((sale) => sale.cents).sort((x, y) => x - y);
  const count = amounts.length;
  const revenue = amounts.reduce((sum, cents) => sum + cents, 0);
  const mid = Math.floor(count / 2);
  const medianCents =
    count === 0
      ? 0
      : count % 2 === 1
        ? (amounts[mid] as number)
        : divRoundHalfUp(
            (amounts[mid - 1] as number) + (amounts[mid] as number),
            2
          );
  const byCategory: Record<string, Bucket> = {};
  for (const sale of sales) {
    const bucket = (byCategory[sale.category] ??= { count: 0, revenue: 0 });
    bucket.count++;
    bucket.revenue += sale.cents;
  }
  return {
    count,
    revenue,
    averageCents: count === 0 ? 0 : divRoundHalfUp(revenue, count),
    medianCents,
    largestCents: count === 0 ? 0 : (amounts[count - 1] as number),
    byCategory,
  };
}

/** The first `n` categories by revenue, highest first, ties by name in code-unit order. */
function rankOf(sales: readonly Sale[], n: number): Ranked[] {
  return Object.entries(statsOf(sales).byCategory)
    .map(([category, bucket]) => ({ category, ...bucket }))
    .sort(
      (x, y) =>
        y.revenue - x.revenue ||
        (x.category < y.category ? -1 : x.category > y.category ? 1 : 0)
    )
    .slice(0, n);
}

/** What is wrong with a totals() result, one note per figure with expected and got. */
function totalsProblems(value: unknown, want: Stats): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return [`totals() should resolve to an object, got ${describe(value)}`];
  const got = value as Record<string, unknown>;
  const problems: string[] = [];
  for (const figure of FIGURES)
    if (got[figure] !== want[figure])
      problems.push(
        `${figure}: expected ${want[figure]}, got ${describe(got[figure])}`
      );
  const buckets = got.byCategory;
  if (!buckets || typeof buckets !== 'object' || Array.isArray(buckets)) {
    problems.push(
      `byCategory: expected ${JSON.stringify(want.byCategory)}, got ${describe(buckets)}`
    );
    return problems;
  }
  const have = buckets as Record<string, unknown>;
  for (const name of new Set([
    ...Object.keys(want.byCategory),
    ...Object.keys(have),
  ])) {
    const expected = want.byCategory[name];
    const actual = have[name] as Partial<Bucket> | undefined;
    if (
      !expected ||
      !actual ||
      actual.count !== expected.count ||
      actual.revenue !== expected.revenue
    )
      problems.push(
        `byCategory.${name}: expected ${expected ? JSON.stringify(expected) : 'none'}, got ${describe(actual)}`
      );
  }
  return problems;
}

/** A topCategories() result as ranked buckets, or undefined when it is not a list of objects. */
function rankedOf(value: unknown): Ranked[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((item) => ({
    category: String(item?.category),
    count: Number(item?.count),
    revenue: Number(item?.revenue),
  }));
}

const sameRanking = (got: Ranked[], want: Ranked[]) =>
  got.length === want.length &&
  want.every(
    (row, i) =>
      got[i]?.category === row.category &&
      got[i]?.count === row.count &&
      got[i]?.revenue === row.revenue
  );

const showRanking = (rows: Ranked[]) =>
  `[${rows.map((row) => `${row.category} ${row.count} sales ${row.revenue}`).join(', ')}]`;

const listedFrom = (sale: Sale): Listed => ({
  product: sale.product,
  amountCents: sale.cents,
  category: sale.category,
});

/** A recent() result as sales, or undefined when it is not a list of objects. */
function listedOf(value: unknown): Listed[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((item) => ({
    product: String(item?.product),
    amountCents: Number(item?.amountCents),
    category: String(item?.category),
  }));
}

const sameListed = (got: Listed[], want: Listed[]) =>
  got.length === want.length &&
  want.every(
    (sale, i) =>
      got[i]?.product === sale.product &&
      got[i]?.amountCents === sale.amountCents &&
      got[i]?.category === sale.category
  );

const sameSet = (got: Listed[], want: Listed[]) =>
  got.length === want.length &&
  want.every((sale) =>
    got.some(
      (item) =>
        item.product === sale.product &&
        item.amountCents === sale.amountCents &&
        item.category === sale.category
    )
  );

const showListed = (sales: Listed[]) =>
  `[${sales.map((sale) => sale.product).join(', ')}]`;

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

const describe = (value: unknown) => preview(JSON.stringify(value ?? null));

function preview(body: string): string {
  return body.replace(/\s+/g, ' ').slice(0, 200);
}

function fail(
  name: string,
  notes: string
): { passed: false; checks: CheckResult[] } {
  return { passed: false, checks: [{ name, passed: false, notes }] };
}
