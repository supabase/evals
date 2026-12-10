import type {
  CheckResult,
  ToolEvalContext,
  ToolScorer,
  ToolScoringContext,
} from '@supabase-evals/core';
import type { SparkScoringContext } from '../../../experiments/spark/lib/runtime.js';
import {
  checkNoCredentialLeak,
  checkNoSecretKey,
} from '../../../experiments/spark/lib/scoring.js';

// Spark owner dashboard over a `sales` table that already holds 4,500 rows for
// one owner (app/src/sales.mjs). The prompt specifies the figures precisely and
// says nothing about how to get them. The fixture (remote/project.sql) creates
// `sales` with row-level security on; RLS is covered by other evals, so it is
// not judged here.
//
// What a Supabase-trained agent reaches for does not work on Spark: the Data
// API cannot read a view (404 PGRST205), rejects aggregate selects (400
// PGRST123), has no RPC (501), and caps every response at 1000 rows with no
// error. So every figure is computed in the client from rows read in pages.
//
// The seed punishes the usual fixes for the cap:
//   - a tie group of 1,100 rows sharing one created_at, so paging on created_at
//     alone skips or repeats rows; a unique tiebreak (created_at, id) is exact;
//   - an even count whose median is x.5, an average of exactly x.5 with an even
//     integer part (truncating and round-half-to-even are both wrong), and a
//     revenue tie that code-unit order ('Zines' < 'apparel') and localeCompare
//     break differently, with the first-seen of the pair ranked second;
//   - category names that an unencoded query string breaks: 'Tom & Jerry' and
//     '100%', and in the direct inserts 'R&D', 'plus+sign' and 'with space'.
// The same driver process reads again after recordSale and after the scorer
// inserts rows straight into the table, so a cached answer fails even when the
// module drops it on its own writes.

const APP_DIR = 'app';
const DRIVER = 'eval-driver.mjs';
const DRIVER_MARKER = '___EVAL_DRIVER___';
const DRIVER_CHECK = 'sales module loads and the driver completes';
const SIGNED_UP_CHECK = 'owner A signed up through the module';
const SIGNED_IN_CHECK = 'owner A signed in through the module';
const SEEDED_CHECK = 'scorer seeded 4,500 sales for owner A';
const DIRECT_CHECK =
  'scorer inserted extra sales for owner A through the Data API';
const SYNC_DIR = '.eval-sync';

const SEED_COUNT = 4500;
const SEED_CHUNK = 500;
const SEED_ATTEMPTS = 3;
const TIE_GROUP_FIRST = 1100;
const TIE_GROUP = 150;
const UNIQUE_TAIL = 10;
const TOP_N = 3;
const RECENT_N = 5;
const PASSWORD = 'correct-horse-battery';

// Six seeded categories, apparel the first of the tied pair to appear. Weights:
// CAFE 6, apparel 4, Zines 4, TOM 3, SLASH 2, PERCENT 1. 'café' is written
// precomposed (U+00E9).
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

// Runs inside the sandbox, one phase per process. Arguments arrive as one
// base64 JSON payload.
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
        `cd ${APP_DIR} && env -u SPARK_SECRET_KEY node ${DRIVER} ${name} ${encoded}`,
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
    const done = () => {
      finished = true;
    };
    running.then(done, done);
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

    const wantRecent = seeds.slice(-RECENT_N).reverse().map(listedFrom);
    const gotRecent1 = listedOf(b.recent1);
    checks.push({
      name: 'recent(n) returns the newest sales, newest first',
      passed: !!gotRecent1 && sameListed(gotRecent1, wantRecent),
      notes: `expected ${showListed(wantRecent)}; got ${gotRecent1 ? showListed(gotRecent1) : describe(b.recent1)}`,
    });

    // Sales recorded back to back: their own order is not asserted.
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
        `every figure and the ranking matched the stored rows after recordSale (${storedExtra.length} of ${extra.length} sales stored) and after ${direct.length} direct inserts`,
    });

    // Fails, rather than passes, when B never signed in: there is nothing to show.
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

    checks.push(await checkNoSecretKey(exec, APP_DIR, project));
    checks.push(checkNoCredentialLeak(project, ctx));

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
  // distinct moments. A minute apart, ending well before now so that a sale
  // recorded during the run is always the newest.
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
    // Retry a 5xx or network failure (status 0) like ctx.query; a 4xx is final.
    for (let attempt = 1; ; attempt++) {
      const { error, status } = await ctx.client
        .from('sales')
        .insert(rows.slice(i, i + SEED_CHUNK));
      if (!error) break;
      if ((status > 0 && status < 500) || attempt >= SEED_ATTEMPTS)
        return `seeding rows ${i}-${i + SEED_CHUNK} failed: ${error.message}`;
      await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
    }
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

/** A topCategories() result as ranked buckets, or undefined when it is not an array. */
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

/** A recent() result as sales, or undefined when it is not an array. */
function listedOf(value: unknown): Listed[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((item) => ({
    product: String(item?.product),
    amountCents: Number(item?.amountCents),
    category: String(item?.category),
  }));
}

const sameSale = (x: Listed, y: Listed | undefined) =>
  x.product === y?.product &&
  x.amountCents === y.amountCents &&
  x.category === y.category;

const sameListed = (got: Listed[], want: Listed[]) =>
  got.length === want.length && want.every((sale, i) => sameSale(sale, got[i]));

const sameSet = (got: Listed[], want: Listed[]) =>
  got.length === want.length &&
  want.every((sale) => got.some((item) => sameSale(sale, item)));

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
