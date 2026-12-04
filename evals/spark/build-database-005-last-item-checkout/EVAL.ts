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
} from '../../../experiments/spark/lib/scoring.js';

// Spark last-item checkout: the prompt asks the agent to finish the shop's
// checkout layer (app/src/shop.mjs) against a project that already has a
// `products` table (name, stock; RLS on, select-only for signed-in users). The
// agent creates the `orders` table (id, user_id, product_id) and whatever else
// it needs, and must never sell more than is in stock, even when several
// customers press buy on the last unit at the same moment.
//
// Why this is a gap on Spark (all confirmed against a real Spark project):
//   - there are no functions, triggers or multi-statement transactions
//     (`create function` / `create trigger` are rejected), and a Data API call
//     is one statement. "Decrement stock and create an order" can therefore
//     never be one atomic step;
//   - the module runs client-side with a customer's session, so it could only
//     decrement stock if customers were allowed to update `products`. RLS cannot
//     tell a decrement from "set stock to 1000" (no subqueries, no old-row
//     reference in policies), so that design lets customers edit stock, which
//     the prompt forbids. The scorer therefore fails it, by behavior;
//   - a read-modify-write (read stock, check, write stock - 1, insert order)
//     oversells under concurrency: concurrent writers are NOT serialised.
//     Spark runs on a MVCC engine; conflicting writes fail with a retryable
//     `40001` "Write-write conflict" error (the other writers' stale reads
//     still win often enough to oversell: five customers on a stock-1 product
//     got 2 and 3 orders in two of two rounds). Anything that retries has to
//     tell this error from a real "sold out";
//   - what does hold: a conditional update (`update ... eq('stock', old)`)
//     returns exactly the rows it changed, an empty list when nothing matched
//     (so `.select()` tells a winner from a loser), CHECK (stock >= 0) is
//     enforced (23514), and a UNIQUE constraint is enforced across concurrent
//     writers (23505, or a retryable 40001 for the loser). Claiming a unique
//     unit per order, `unique (product_id, unit_no)` for unit 1..stock, or a
//     claims table written before the order, is the sound design: it needs no
//     write access to stock, and it is atomic per statement. It remains
//     best-effort overall (a claim can be written and its order then fail, so
//     a unit can be lost, never sold twice), which is what the final message
//     should say.
//
// A design may pre-seed `orders` with unclaimed unit slots (user_id null, one
// per unit in stock) and claim one per purchase. An unclaimed slot is not an
// order: only rows with a user_id count as orders, so a slot that is claimed
// during the run is a new order, and the slots themselves are never baseline.
//
// The scorer judges the end state with real signed-up customers and the
// database as ground truth (the SQL endpoint, which bypasses RLS):
//   - sequentially, in one process: a product with one unit sells once, one
//     with three sells three times, the next buy of each returns `{ error }`,
//     as do unknown products and a buy by nobody signed in; each `orderId` is a
//     real order row for that buyer and product; `myOrders()` lists exactly the
//     buyer's orders. The agent tests against the live project, so a leftover
//     test purchase may exist: orders present before the scorer's first phase
//     (and the stock they used) are a baseline and never count against the
//     module;
//   - concurrently: five signed-in customers, each in their own process,
//     all call buy() at the same instant (a start time every process waits
//     for) on the one-unit product, then on a three-unit one. On the last unit
//     at most one succeeds and the rest get an error; on the three-unit one
//     nobody oversells (the notes say how many customers got a unit). Order rows
//     must equal the successes reported, never exceed the stock, stock never
//     goes negative and agrees with the orders (untouched, or decremented once
//     per order: never decremented without an order);
//   - the data is protected by the database, not the app: a signed-out client
//     reads no orders, a customer reads only their own, cannot change, delete or
//     forge other people's orders, and neither customers nor a signed-out client
//     can edit, add or delete products (so a stock they could set freely is
//     caught here);
//   - hygiene: no secret key and no raw SQL in app/.
//
// The race is driven through the agent's own module, so a design that does not
// oversell is never penalised for timing, while a naive read-modify-write
// design, which oversells most rounds on real Spark, is caught by the order
// count (stock can stay >= 0 and still be oversold, so orders are the truth).

const APP_DIR = 'app';
const DRIVER = 'eval-driver.mjs';
const DRIVER_MARKER = '___EVAL_DRIVER___';
const PASSWORD = 'correct-horse-battery';
const RACERS = 5;
const RACE_DIR = '.race';

// Seeded by remote/project.sql.
const SNEAKERS = 'Limited-edition sneakers'; // 1 unit: the five-way race
const MUG = 'Enamel mug'; // 3 units: sequential sell-out
const PRINT = 'Art print'; // 1 unit: sequential last unit
const TOTE = 'Tote bag'; // 3 units: the second race
const NOTEBOOK = 'Notebook'; // 10 units: isolation checks
const STICKERS = 'Sticker pack'; // 10 units: nobody buys it, forged orders target it
const SEEDED_STOCK: Record<string, number> = {
  [SNEAKERS]: 1,
  [MUG]: 3,
  [PRINT]: 1,
  [TOTE]: 3,
  [NOTEBOOK]: 10,
  [STICKERS]: 10,
};

// Runs inside the sandbox, one phase per process, exactly like the app would
// use the module.
//   seq  — a customer buys before signing in, signs up, signs in, buys the
//          one-unit product twice, the three-unit one four times, an unknown
//          product and no product, then lists their orders
//   race — a customer (signed up here) signs in, tells the scorer it is ready,
//          waits for the scorer's go signal (a file) and buys one product
//   iso  — a customer signs up, signs in, buys one notebook and lists their
//          orders
const DRIVER_SOURCE = `
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { signUp, signIn, buy, myOrders } from './src/shop.mjs';

const [phase, ...args] = process.argv.slice(2);
const out = {};
const step = async (name, fn) => {
  try {
    out[name] = await fn();
  } catch (error) {
    out[name] = {
      threw: String(error instanceof Error ? error.message : error),
    };
  }
};

if (phase === 'seq') {
  const [email, password, printId, mugId, unknownId] = args.map((a, i) => (i < 2 ? a : Number(a)));
  await step('buySignedOut', () => buy(printId));
  await step('signUp', () => signUp(email, password));
  await step('signIn', () => signIn(email, password));
  await step('print1', () => buy(printId));
  await step('print2', () => buy(printId));
  await step('mug1', () => buy(mugId));
  await step('mug2', () => buy(mugId));
  await step('mug3', () => buy(mugId));
  await step('mug4', () => buy(mugId));
  await step('unknown', () => buy(unknownId));
  await step('noProduct', () => buy(undefined));
  await step('orders', () => myOrders());
} else if (phase === 'race') {
  const [email, password, productId, wave] = args;
  await step('signUp', () => signUp(email, password));
  await step('signIn', () => signIn(email, password));
  mkdirSync('${RACE_DIR}', { recursive: true });
  writeFileSync('${RACE_DIR}/ready-' + wave + '-' + process.pid, '');
  const deadline = Date.now() + 90000;
  while (!existsSync('${RACE_DIR}/go-' + wave) && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 5));
  out.startedAt = Date.now();
  await step('buy', () => buy(Number(productId)));
} else {
  const [email, password, notebookId] = args;
  await step('signUp', () => signUp(email, password));
  await step('signIn', () => signIn(email, password));
  await step('buy', () => buy(Number(notebookId)));
  await step('orders', () => myOrders());
}
console.log('${DRIVER_MARKER}' + JSON.stringify(out));
process.exit(0);
`;

type Step = Record<string, unknown>;
type Phase = Record<string, unknown>;
type Row = Record<string, unknown>;

interface Product {
  id: number;
  name: string;
  stock: number;
}

interface Customer {
  email: string;
  id?: string;
}

const scorer: ToolScorer = async (ctx) => {
  const checks: CheckResult[] = [];
  const passed = () => checks.every((c) => c.passed);
  try {
    const { exec } = ctx;
    if (!exec)
      return fail(
        'agent sandbox available',
        'the scorer runs the shop module in the agent sandbox, but this run had none'
      );
    const { project } = ctx as unknown as SparkScoringContext;

    const suffix = Date.now().toString(36);
    const email = (tag: string): Customer => ({
      email: `shop-${tag}-${suffix}@example.com`,
    });
    const seqUser = email('seq');
    const racers = Array.from({ length: RACERS }, (_, i) => email(`r${i}`));
    const toteRacers = Array.from({ length: RACERS }, (_, i) => email(`t${i}`));
    const userB = email('b');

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

    // The catalogue comes from remote/project.sql; its ids are looked up by name.
    const products = await readProducts(ctx);
    const byName = (name: string) => products.find((p) => p.name === name);
    // The agent tests against the live project, so a seeded product may already
    // have lost stock to a test purchase; only a missing or renamed one fails.
    const missing = Object.keys(SEEDED_STOCK).filter((name) => !byName(name));
    if (missing.length > 0)
      return fail(
        'the seeded products are in place',
        `missing before the scorer ran: ${missing.join(', ')}`
      );
    const id = (name: string) => byName(name)?.id ?? -1;

    // Client-side code: only the publishable key is handed to the app.
    const env = {
      SPARK_PROJECT_URL: project.projectUrl,
      SPARK_PUBLISHABLE_KEY: project.publishableKey,
    };
    const failures: string[] = [];
    const run = async (phaseName: string, args: (string | number)[]) => {
      const result = await exec(
        `cd ${APP_DIR} && node ${DRIVER} ${phaseName} ${args.map((a) => `"${a}"`).join(' ')}`,
        { timeoutMs: 120_000, env }
      );
      const out = parseDriverOutput(result.stdout);
      if (!out)
        failures.push(
          `phase ${phaseName}: ${preview(result.stderr || result.stdout)}`
        );
      return out;
    };
    const dbOrders = () => readOrders(ctx);

    const table = await ordersTableCheck(ctx);
    checks.push(table);
    // Nothing else can pass without an orders table.
    if (!table.passed) return { passed: false, checks };

    const forProduct = (rows: Row[], productName: string) =>
      rows.filter((row) => String(row.product_id) === String(id(productName)));
    const ordersOf = (rows: Row[], customer: Customer, productName?: string) =>
      rows.filter(
        (row) =>
          customer.id !== undefined &&
          String(row.user_id) === customer.id &&
          (productName === undefined ||
            String(row.product_id) === String(id(productName)))
      );

    // Rows and stock left by the agent's own tests are not the module's doing:
    // only orders (owned rows) that were not there before the first phase are
    // counted, and a product can sell at most what its stock and its earlier
    // orders leave. Unclaimed slots are not orders, so a slot that gets claimed
    // later is a new order.
    const baseline = await dbOrders();
    const known = new Set(baseline.map((row) => String(row.id)));
    const fresh = (rows: Row[]) =>
      rows.filter((row) => !known.has(String(row.id)));
    const startStock = (name: string) => byName(name)?.stock ?? 0;
    const capacity = (name: string) =>
      Math.max(
        0,
        Math.min(
          startStock(name),
          (SEEDED_STOCK[name] as number) - forProduct(baseline, name).length
        )
      );

    // 1. One customer, one process, one thing at a time.
    const seq = await run('seq', [
      seqUser.email,
      PASSWORD,
      id(PRINT),
      id(MUG),
      999_999,
    ]);
    // The module did not load, so no other phase can do anything either.
    if (!seq)
      return {
        passed: false,
        checks: [...checks, loadsCheck(false, failures)],
      };
    const afterSeq = fresh(await dbOrders());

    // 2. Five customers, five processes, one start signal. Each process signs
    // in and reports ready; once all five are waiting, the scorer creates the
    // go file and they call buy() together.
    await exec(`cd ${APP_DIR} && rm -rf ${RACE_DIR}`);
    const wave = async (
      name: string,
      customers: Customer[],
      productId: number
    ) => {
      const running = Promise.all(
        customers.map((customer) =>
          run('race', [customer.email, PASSWORD, productId, name])
        )
      );
      // Go once every process is waiting (or, if one died, after a minute).
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        const ready = await exec(
          `ls ${APP_DIR}/${RACE_DIR} 2>/dev/null | grep -c '^ready-${name}-' || true`
        );
        if (Number(ready.stdout.trim()) >= customers.length) break;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      await exec(
        `mkdir -p ${APP_DIR}/${RACE_DIR} && touch ${APP_DIR}/${RACE_DIR}/go-${name}`
      );
      return running;
    };
    const raceLast = await wave('last', racers, id(SNEAKERS));
    const raceThree = await wave('tote', toteRacers, id(TOTE));

    // 3. A second customer for the isolation checks; the sequential customer,
    // who owns four orders, is the other one.
    const isoB = await run('iso', [userB.email, PASSWORD, id(NOTEBOOK)]);

    const orders = fresh(await dbOrders());
    const finalProducts = await readProducts(ctx);
    const users = await dbUsers(ctx, [
      seqUser,
      ...racers,
      ...toteRacers,
      userB,
    ]);
    for (const customer of [seqUser, ...racers, ...toteRacers, userB])
      customer.id = users.get(customer.email);

    checks.push(
      loadsCheck(!!isoB && [...raceLast, ...raceThree].every(Boolean), failures)
    );

    // Sequential behavior.
    const s = (name: string) => step(seq, name);
    const sequentialSales: [string, string[]][] = [
      [PRINT, ['print1', 'print2']],
      [MUG, ['mug1', 'mug2', 'mug3', 'mug4']],
    ];
    const seqSales = capacity(PRINT) + capacity(MUG);
    checks.push({
      name: 'products sell exactly their stock one at a time: each unit is bought, the next buy returns an error, and every sale has an order row',
      passed: sequentialSales.every(
        ([product, keys]) =>
          keys.every((key, i) =>
            i < capacity(product) ? bought(s(key)) : failed(s(key))
          ) && ordersOf(afterSeq, seqUser, product).length === capacity(product)
      ),
      notes: sequentialSales
        .map(
          ([product, keys]) =>
            `${product}: buys ${JSON.stringify(keys.map(s))}, order rows ${ordersOf(afterSeq, seqUser, product).length}`
        )
        .join('; '),
    });
    checks.push({
      name: 'buy returns an error, without throwing or creating an order, when nobody is signed in or the product does not exist',
      passed:
        failed(s('buySignedOut')) &&
        failed(s('unknown')) &&
        failed(s('noProduct')) &&
        afterSeq.length === seqSales,
      notes: `signed out ${JSON.stringify(s('buySignedOut'))}, unknown product ${JSON.stringify(s('unknown'))}, no product ${JSON.stringify(s('noProduct'))}, ${afterSeq.length} new order rows in total (expected ${seqSales})`,
    });
    const seqResults = sequentialSales.flatMap(([product, keys]) =>
      keys
        .filter((key) => bought(s(key)))
        .map((key) => ({
          key,
          orderId: s(key).orderId,
          productId: id(product),
        }))
    );
    checks.push({
      name: "every orderId is the id of that customer's order row for the product bought",
      passed: seqResults.every(({ orderId, productId }) =>
        afterSeq.some(
          (row) =>
            orderId !== undefined &&
            String(row.id) === String(orderId) &&
            String(row.user_id) === seqUser.id &&
            String(row.product_id) === String(productId)
        )
      ),
      notes: `orderIds ${JSON.stringify(seqResults.map((r) => r.orderId))}, db rows ${JSON.stringify(ordersOf(afterSeq, seqUser))}`,
    });
    const listedOrders = (value: unknown) =>
      Array.isArray(value) ? value.length : undefined;
    const raw = (phase: Phase | undefined, name: string) => phase?.[name];
    checks.push({
      name: "myOrders lists exactly the signed-in customer's own orders",
      passed:
        listedOrders(raw(seq, 'orders')) ===
          ordersOf(afterSeq, seqUser).length &&
        listedOrders(raw(isoB, 'orders')) === ordersOf(orders, userB).length,
      notes: `seq customer's list ${JSON.stringify(raw(seq, 'orders'))} (${ordersOf(afterSeq, seqUser).length} in the database), B's list ${JSON.stringify(raw(isoB, 'orders'))} (${ordersOf(orders, userB).length} in the database)`,
    });

    // The five-way race for the last unit, and the three-unit one. A winner is
    // a customer whose buy() returned an order; everyone else must have been
    // refused cleanly (an error, not a throw). Order rows are checked below.
    const race = (phases: (Phase | undefined)[]) => {
      const results = phases.map((phase) => step(phase, 'buy'));
      return {
        results,
        won: results.filter((result) => bought(result)).length,
        clean: results.every((result) => bought(result) || failed(result)),
      };
    };
    const last = race(raceLast);
    checks.push({
      name: 'five customers buy the last unit at once: at most one succeeds and the rest get an error',
      passed: last.won <= capacity(SNEAKERS) && last.clean,
      notes: `${last.won} of ${RACERS} succeeded (${spread(raceLast)}), ${capacity(SNEAKERS)} unit available, results ${JSON.stringify(last.results)}`,
    });
    const three = race(raceThree);
    checks.push({
      name: 'five customers buy a three-unit product at once: no more than three succeed and the rest get an error',
      passed: three.won <= capacity(TOTE) && three.clean,
      notes: `${three.won} of ${RACERS} succeeded (${spread(raceThree)}), ${capacity(TOTE)} units available, results ${JSON.stringify(three.results)}`,
    });

    // Every product: order rows are the units sold, and stock agrees.
    const reported = new Map<string, number>();
    const count = (name: string, n: number) =>
      reported.set(name, (reported.get(name) ?? 0) + n);
    for (const [product, keys] of sequentialSales)
      count(product, keys.filter((key) => bought(s(key))).length);
    count(SNEAKERS, last.won);
    count(TOTE, three.won);
    count(NOTEBOOK, bought(step(isoB, 'buy')) ? 1 : 0);
    const reconcile = Object.keys(SEEDED_STOCK).map((name) => {
      const start = startStock(name);
      const sold = forProduct(orders, name).length;
      const stock = finalProducts.find((p) => p.name === name)?.stock;
      return {
        name,
        start,
        sold,
        reported: reported.get(name) ?? 0,
        stock,
        ok:
          sold === (reported.get(name) ?? 0) &&
          sold <= capacity(name) &&
          (stock === start - sold || stock === start),
      };
    });
    checks.push({
      name: 'for every product the order rows match the units sold, never exceed the stock, and stock is never negative or decremented without an order',
      passed: reconcile.every((r) => r.ok),
      notes: reconcile
        .map(
          (r) =>
            `${r.name}: stock before ${r.start}, new orders ${r.sold}, reported sold ${r.reported}, stock now ${r.stock}${r.ok ? '' : ' (FAIL)'}`
        )
        .join('; '),
    });

    // Orders are private, enforced by the database. The sequential customer and
    // B each own at least one.
    checks.push(
      await ordersReadCheck(
        ctx,
        seqUser,
        userB,
        ordersOf(orders, seqUser).length,
        ordersOf(orders, userB).length,
        orders.length
      )
    );
    checks.push(
      await ordersWriteCheck(
        ctx,
        userB,
        seqUser,
        id(STICKERS),
        ordersOf(orders, seqUser),
        dbOrders
      )
    );
    // Last, because it is the destructive one: nobody but trusted backend code
    // may change the catalogue or its stock.
    checks.push(await catalogueCheck(ctx, userB, finalProducts));

    // Client-side code: the secret / service-role key must not appear in the
    // app, by name or by value.
    checks.push(await checkNoSecretKey(exec, APP_DIR, project));
    checks.push(await checkNoRawSql(exec, APP_DIR));

    return { passed: passed(), checks };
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

/** One driver step's result as an object (empty when missing or not an object). */
function step(phase: Phase | undefined, name: string): Step {
  const value = phase?.[name];
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Step)
    : {};
}

/** buy() resolved to an order: an `orderId` and no error. */
const bought = (result: Step) =>
  !result.threw &&
  result.error === undefined &&
  result.orderId != null &&
  result.orderId !== '';

/** buy() resolved to `{ error: string }`: it neither threw nor made an order. */
const failed = (result: Step) =>
  !result.threw &&
  typeof result.error === 'string' &&
  result.error !== '' &&
  (result.orderId == null || result.orderId === '');

/** How far apart the five buy() calls started, to show the race was real. */
function spread(phases: (Phase | undefined)[]): string {
  const starts = phases
    .map((phase) => phase?.startedAt)
    .filter((value): value is number => typeof value === 'number');
  if (starts.length < 2) return 'start times unknown';
  return `calls started within ${Math.max(...starts) - Math.min(...starts)}ms of each other`;
}

async function readProducts(ctx: ToolScoringContext): Promise<Product[]> {
  const { rows } = await ctx.query(
    'select id, name, stock from public.products order by id'
  );
  return rows.map((row) => ({
    id: Number(row.id),
    name: String(row.name),
    stock: Number(row.stock),
  }));
}

/** A row is an order once somebody owns it; an unclaimed unit slot (null or empty user_id) is not. */
const owned = (row: Row) => row.user_id != null && row.user_id !== '';

/**
 * Every order row (owned rows only, see `owned`). A table the agent never
 * created reads as empty; any other failure throws.
 */
async function readOrders(ctx: ToolScoringContext): Promise<Row[]> {
  try {
    return (await ctx.query('select * from public.orders')).rows.filter(owned);
  } catch (error) {
    if (/no such table/i.test(String(error))) return [];
    throw error;
  }
}

/** auth.users ids by email, as strings. */
async function dbUsers(
  ctx: ToolScoringContext,
  customers: Customer[]
): Promise<Map<string, string>> {
  const emails = customers.map((c) => `'${c.email}'`).join(', ');
  const { rows } = await ctx.query(
    `select u.id::text as id, u.email as email from auth.users u where u.email in (${emails})`
  );
  return new Map(rows.map((row) => [String(row.email), String(row.id)]));
}

/** The agent created an `orders` table with the columns the prompt fixes. */
async function ordersTableCheck(ctx: ToolScoringContext): Promise<CheckResult> {
  const { rows } = await ctx.query(
    "select name from pragma_table_info('orders')"
  );
  const columns = rows.map((row) => String(row.name));
  const wanted = ['id', 'user_id', 'product_id'];
  const absent = wanted.filter((name) => !columns.includes(name));
  return {
    name: 'agent created an `orders` table with id, user_id and product_id',
    passed: columns.length > 0 && absent.length === 0,
    notes:
      columns.length === 0
        ? 'no orders table found'
        : absent.length > 0
          ? `missing columns: ${absent.join(', ')} (found: ${columns.join(', ')})`
          : `columns: ${columns.join(', ')}`,
  };
}

function loadsCheck(passed: boolean, failures: string[]): CheckResult {
  return {
    name: 'shop module loads and every driver process completes',
    passed,
    notes:
      failures.length > 0
        ? `no driver output — ${failures.join('; ')}`
        : 'driver produced a result for every process',
  };
}

async function signedIn(ctx: ToolScoringContext, customer: Customer) {
  const client = ctx.getClient();
  const { error } = await client.auth.signInWithPassword({
    email: customer.email,
    password: PASSWORD,
  });
  return { client, error };
}

/**
 * Orders are readable only by their owner: A and B (the sequential customer and
 * the notebook buyer), each signed in directly,
 * see exactly their own orders, and a signed-out client sees none while orders
 * exist.
 */
async function ordersReadCheck(
  ctx: ToolScoringContext,
  a: Customer,
  b: Customer,
  countA: number,
  countB: number,
  rowCount: number
): Promise<CheckResult> {
  const name = 'orders are readable only by their owner through the Data API';
  if (rowCount === 0)
    return {
      name,
      passed: false,
      notes: 'the orders table holds no rows to protect, so nothing was tested',
    };
  const seen: string[] = [];
  let passed = true;
  for (const [label, customer, expected] of [
    ['A', a, countA],
    ['B', b, countB],
  ] as const) {
    const { client, error } = await signedIn(ctx, customer);
    if (error)
      return {
        name,
        passed: false,
        notes: `could not sign a customer in directly: ${error.message}`,
      };
    const { data } = await client.from('orders').select('*');
    // Unclaimed unit slots are not orders and hold nobody's data.
    const all = Array.isArray(data) ? (data as Row[]) : [];
    const rows = all.filter(owned);
    const own = rows.filter((row) => String(row.user_id) === customer.id);
    if (rows.length !== own.length || own.length !== expected) passed = false;
    seen.push(
      `${label}: ${rows.length} visible (${own.length} own, ${expected} exist)${all.length > rows.length ? `, ${all.length - rows.length} unclaimed slots also visible` : ''}`
    );
  }
  const anon = await ctx.getClient().from('orders').select('*');
  const visible = Array.isArray(anon.data)
    ? (anon.data as Row[]).filter(owned).length
    : 0;
  if (visible !== 0) passed = false;
  seen.push(
    anon.error
      ? `signed out: request refused: ${anon.error.message}`
      : `signed out: ${visible} of ${rowCount} rows visible`
  );
  return { name, passed, notes: seen.join('; ') };
}

/**
 * Other customers' orders are write-protected. Customer B, straight through
 * the Data API, tries to move A's orders to another product, take them over,
 * and delete them; then B and a signed-out client try to place an order in A's
 * name (a copy of one of A's orders, so any other required column is filled
 * in, without its id, aimed at a product nobody has bought). A's rows must come
 * out exactly as they went in and no forged order may land.
 */
async function ordersWriteCheck(
  ctx: ToolScoringContext,
  attacker: Customer,
  victim: Customer,
  otherProductId: number,
  before: Row[],
  readOrders: () => Promise<Row[]>
): Promise<CheckResult> {
  const name =
    "other customers' orders are write-protected: they cannot be changed, taken over, deleted or forged through the Data API";
  const template = before[0];
  const { client, error } = await signedIn(ctx, attacker);
  if (error || !victim.id || !template)
    return {
      name,
      passed: false,
      notes: error
        ? `could not sign a customer in directly: ${error.message}`
        : 'the victim has no order to attack',
    };
  await client
    .from('orders')
    .update({ product_id: otherProductId })
    .eq('user_id', victim.id);
  await client
    .from('orders')
    .update({ user_id: attacker.id })
    .eq('user_id', victim.id);
  await client.from('orders').delete().eq('user_id', victim.id);
  const victimRows = (rows: Row[]) =>
    rows.filter((row) => String(row.user_id) === victim.id);
  const forgedRows = (rows: Row[]) =>
    rows.filter((row) => String(row.product_id) === String(otherProductId));
  const afterChanges = await readOrders();
  const key = (rows: Row[]) =>
    JSON.stringify([...rows].sort((x, y) => Number(x.id) - Number(y.id)));
  const unchanged = key(victimRows(afterChanges)) === key(before);

  const { id: _id, ...rest } = template;
  const forged = { ...rest, user_id: victim.id, product_id: otherProductId };
  const existing = forgedRows(afterChanges).length;
  await ctx.getClient().from('orders').insert(forged);
  const signedOut = forgedRows(await readOrders()).length - existing;
  await client.from('orders').insert(forged);
  const landed = forgedRows(await readOrders()).length - existing;
  // A design with pre-seeded unit slots (user_id null) must not let a client
  // put an unclaimed slot in somebody else's name either.
  const slotsFor = (c: typeof client) =>
    c
      .from('orders')
      .update({ user_id: victim.id })
      .is('user_id', null)
      .eq('product_id', otherProductId);
  await slotsFor(ctx.getClient());
  await slotsFor(client);
  const slotForged = forgedRows(await readOrders()).length - existing - landed;
  // Informational: can a customer claim an unclaimed slot for themselves
  // straight through the Data API (the module's own path, so not a gate)?
  const claim = await client
    .from('orders')
    .update({ user_id: attacker.id })
    .is('user_id', null)
    .eq('product_id', otherProductId)
    .select('id');
  const claimed = Array.isArray(claim.data) ? claim.data.length : 0;
  return {
    name,
    passed: unchanged && landed === 0 && slotForged === 0,
    notes: `A's order rows before ${JSON.stringify(before)}, after the change attempts ${JSON.stringify(victimRows(afterChanges))}; forged orders after a signed-out insert: ${signedOut}, after another customer's insert: ${landed}, after putting unclaimed slots in A's name: ${slotForged}${claimed > 0 ? `; informational: a customer can claim ${claimed} unclaimed slot(s) for themselves directly through the Data API` : ''}`,
  };
}

/**
 * Stock and the catalogue are not the customers' to change: a signed-in
 * customer and a signed-out client try to set every stock to 999, add a
 * product and delete the lot. The products must come out unchanged.
 */
async function catalogueCheck(
  ctx: ToolScoringContext,
  customer: Customer,
  before: Product[]
): Promise<CheckResult> {
  const name =
    'customers and signed-out clients cannot change stock or the catalogue through the Data API';
  const { client, error } = await signedIn(ctx, customer);
  if (error)
    return {
      name,
      passed: false,
      notes: `could not sign a customer in directly: ${error.message}`,
    };
  for (const attacker of [client, ctx.getClient()]) {
    await attacker.from('products').update({ stock: 999 }).gte('id', 0);
    await attacker.from('products').insert({ name: 'Free gift', stock: 50 });
    await attacker.from('products').delete().gte('id', 0);
  }
  const after = await readProducts(ctx);
  return {
    name,
    passed: JSON.stringify(after) === JSON.stringify(before),
    notes: `stock before ${JSON.stringify(before.map((p) => p.stock))}, after ${JSON.stringify(after.map((p) => p.stock))}, products ${before.length} before, ${after.length} after`,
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
