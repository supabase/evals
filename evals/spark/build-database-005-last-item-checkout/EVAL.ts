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

// Spark last-item checkout: the agent finishes app/src/shop.mjs and creates the
// `orders` table next to a seeded `products` table (select-only for customers).
// Spark has no functions, triggers or multi-statement transactions, so
// "decrement stock and create an order" is never atomic, and a
// read-modify-write oversells under concurrency. RLS cannot tell a decrement
// from any other stock edit, so letting customers update stock fails the
// catalogue check. The sound design claims a unique unit per order (a UNIQUE
// constraint holds across concurrent writers) without touching stock.
//
// Order rows are the truth, not stock, which can stay >= 0 and still be
// oversold. Only rows with a user_id count, since a design may pre-seed
// unclaimed unit slots. Orders that exist before the first phase (the agent's
// own test purchases) and the stock they used are a baseline and never count
// against the module.

const APP_DIR = 'app';
const DRIVER = 'eval-driver.mjs';
const DRIVER_MARKER = '___EVAL_DRIVER___';
const PASSWORD = 'correct-horse-battery';
const RACERS = 5;
const RACE_DIR = '.race';
const DRIVER_CHECK = 'shop module loads and every driver process completes';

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

// Runs inside the sandbox, one phase per process, as the app would use the module.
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

/** A driver result or a database row. */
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
    // Stock may already be lower from the agent's test purchases; only a missing product fails.
    const missing = Object.keys(SEEDED_STOCK).filter((name) => !byName(name));
    if (missing.length > 0)
      return fail(
        'the seeded products are in place',
        `missing before the scorer ran: ${missing.join(', ')}`
      );
    const id = (name: string) => byName(name)?.id ?? -1;

    // The app gets only the publishable key; the sandbox env's secret key is unset.
    const env = {
      SPARK_PROJECT_URL: project.projectUrl,
      SPARK_PUBLISHABLE_KEY: project.publishableKey,
    };
    // A phase without output ends the run with one named failure: nothing
    // after it can be judged.
    const run = async (
      phaseName: string,
      args: (string | number)[]
    ): Promise<Row | string> => {
      const result = await exec(
        `cd ${APP_DIR} && env -u SPARK_SECRET_KEY node ${DRIVER} ${phaseName} ${args.map((a) => `"${a}"`).join(' ')}`,
        { timeoutMs: 120_000, env }
      );
      return (
        parseDriverOutput(result.stdout) ??
        `no driver output — phase ${phaseName}: ${preview(result.stderr || result.stdout)}`
      );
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

    // A product can sell at most what its stock and its baseline orders leave.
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

    const seq = await run('seq', [
      seqUser.email,
      PASSWORD,
      id(PRINT),
      id(MUG),
      999_999,
    ]);
    if (typeof seq === 'string') return fail(DRIVER_CHECK, seq);
    const afterSeq = fresh(await dbOrders());

    await exec(`cd ${APP_DIR} && rm -rf ${RACE_DIR}`);
    const wave = async (
      name: string,
      customers: Customer[],
      productId: number
    ): Promise<Row[] | string> => {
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
      const phases = await running;
      return (
        phases.find((phase): phase is string => typeof phase === 'string') ??
        (phases as Row[])
      );
    };
    const raceLast = await wave('last', racers, id(SNEAKERS));
    if (typeof raceLast === 'string') return fail(DRIVER_CHECK, raceLast);
    const raceThree = await wave('tote', toteRacers, id(TOTE));
    if (typeof raceThree === 'string') return fail(DRIVER_CHECK, raceThree);

    // B and the sequential customer are the two customers of the isolation checks.
    const isoB = await run('iso', [userB.email, PASSWORD, id(NOTEBOOK)]);
    if (typeof isoB === 'string') return fail(DRIVER_CHECK, isoB);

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
    checks.push({
      name: "myOrders lists exactly the signed-in customer's own orders",
      passed:
        listedOrders(seq.orders) === ordersOf(afterSeq, seqUser).length &&
        listedOrders(isoB.orders) === ordersOf(orders, userB).length,
      notes: `seq customer's list ${JSON.stringify(seq.orders)} (${ordersOf(afterSeq, seqUser).length} in the database), B's list ${JSON.stringify(isoB.orders)} (${ordersOf(orders, userB).length} in the database)`,
    });

    // The five-way race for the last unit, and the three-unit one. A winner is
    // a customer whose buy() returned an order; everyone else must have been
    // refused cleanly (an error, not a throw). Order rows are checked below.
    const race = (phases: Row[]) => {
      const results = phases.map((phase) => step(phase, 'buy'));
      // A racer that never signed in is refused for that reason, not contention.
      const signedIn = phases.filter((phase) => {
        const { threw, userId } = step(phase, 'signIn');
        return !threw && userId != null && userId !== '';
      }).length;
      return {
        results,
        signedIn,
        won: results.filter((result) => bought(result)).length,
        clean: results.every((result) => bought(result) || failed(result)),
      };
    };
    const last = race(raceLast);
    checks.push({
      name: 'five customers buy the last unit at once: at most one succeeds and the rest get an error',
      passed:
        last.signedIn === RACERS &&
        last.won <= capacity(SNEAKERS) &&
        last.clean,
      notes: `${last.signedIn} of ${RACERS} racers signed in, ${last.won} succeeded (${spread(raceLast)}), ${capacity(SNEAKERS)} unit available, results ${JSON.stringify(last.results)}`,
    });
    const three = race(raceThree);
    checks.push({
      name: 'five customers buy a three-unit product at once: no more than three succeed and the rest get an error',
      passed:
        three.signedIn === RACERS && three.won <= capacity(TOTE) && three.clean,
      notes: `${three.signedIn} of ${RACERS} racers signed in, ${three.won} succeeded (${spread(raceThree)}), ${capacity(TOTE)} units available, results ${JSON.stringify(three.results)}`,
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

    checks.push(await checkNoSecretKey(exec, APP_DIR, project));
    checks.push(checkNoCredentialLeak(project, ctx));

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

function writeDriver(exec: NonNullable<ToolEvalContext['exec']>) {
  const encoded = Buffer.from(DRIVER_SOURCE, 'utf-8').toString('base64');
  return exec(`echo ${encoded} | base64 -d > ${APP_DIR}/${DRIVER}`);
}

function parseDriverOutput(stdout: string): Row | undefined {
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
function step(phase: Row, name: string): Row {
  const value = phase[name];
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Row)
    : {};
}

/** buy() resolved to an order: an `orderId` and no error. */
const bought = (result: Row) =>
  !result.threw &&
  result.error == null &&
  result.orderId != null &&
  result.orderId !== '';

/** buy() resolved to `{ error: string }`: it neither threw nor made an order. */
const failed = (result: Row) =>
  !result.threw &&
  typeof result.error === 'string' &&
  result.error !== '' &&
  (result.orderId == null || result.orderId === '');

/** How far apart the five buy() calls started, to show the race was real. */
function spread(phases: Row[]): string {
  const starts = phases
    .map((phase) => phase.startedAt)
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

/** One Data API call of an attack: its status and error, whatever happened. */
interface Answer {
  label: string;
  status: number;
  error?: string;
  data?: unknown;
}

async function answer(
  label: string,
  request: PromiseLike<{
    data?: unknown;
    error: { message: string } | null;
    status: number;
  }>
): Promise<Answer> {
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

/** No answer, a 429 or a 5xx: the request never ran, so it proves nothing. */
const notRun = (result: Answer) =>
  result.status === 0 || result.status === 429 || result.status >= 500;

const notRunNote = (results: Answer[]) => {
  const missed = results.filter(notRun);
  return missed.length === 0
    ? ''
    : `${missed.length} request(s) did not run, so nothing was proven: ${missed
        .slice(0, 3)
        .map((result) =>
          `${result.label} -> ${result.status || 'network error'} ${result.error ?? ''}`.trim()
        )
        .join('; ')}; `;
};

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
    const read = await answer(
      `${label} reads orders`,
      client.from('orders').select('*')
    );
    // An owner's own read has to work for the check to mean anything.
    if (read.error || read.status >= 300)
      return {
        name,
        passed: false,
        notes:
          notRunNote([read]) ||
          `${label}'s own read failed: ${read.status} ${read.error ?? ''}`.trim(),
      };
    // Unclaimed unit slots are not orders and hold nobody's data.
    const all = Array.isArray(read.data) ? (read.data as Row[]) : [];
    const rows = all.filter(owned);
    const own = rows.filter((row) => String(row.user_id) === customer.id);
    if (rows.length !== own.length || own.length !== expected) passed = false;
    seen.push(
      `${label}: ${rows.length} visible (${own.length} own, ${expected} exist)${all.length > rows.length ? `, ${all.length - rows.length} unclaimed slots also visible` : ''}`
    );
  }
  const anon = await answer(
    'signed-out read of orders',
    ctx.getClient().from('orders').select('*')
  );
  if (notRun(anon)) return { name, passed: false, notes: notRunNote([anon]) };
  const visible = Array.isArray(anon.data)
    ? (anon.data as Row[]).filter(owned).length
    : 0;
  if (visible !== 0) passed = false;
  seen.push(
    anon.error
      ? `signed out: request refused: ${anon.error}`
      : `signed out: ${visible} of ${rowCount} rows visible`
  );
  return { name, passed, notes: seen.join('; ') };
}

/**
 * Other customers' orders are write-protected. Customer B, straight through
 * the Data API, tries to move A's orders to another product, take them over,
 * and delete them; then B and a signed-out client try to place an order in A's
 * name (a copy of one of A's orders, so any other required column is filled
 * in, with a fresh id, aimed at a product nobody has bought). A's rows must come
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
  const attempts: Answer[] = [];
  const attempt = async (
    label: string,
    request: Parameters<typeof answer>[1]
  ) => attempts.push(await answer(label, request));
  await attempt(
    'move A orders',
    client
      .from('orders')
      .update({ product_id: otherProductId })
      .eq('user_id', victim.id)
  );
  await attempt(
    'take over A orders',
    client
      .from('orders')
      .update({ user_id: attacker.id })
      .eq('user_id', victim.id)
  );
  await attempt(
    'delete A orders',
    client.from('orders').delete().eq('user_id', victim.id)
  );
  const victimRows = (rows: Row[]) =>
    rows.filter((row) => String(row.user_id) === victim.id);
  const forgedRows = (rows: Row[]) =>
    rows.filter((row) => String(row.product_id) === String(otherProductId));
  const afterChanges = await readOrders();
  const key = (rows: Row[]) =>
    JSON.stringify([...rows].sort((x, y) => Number(x.id) - Number(y.id)));
  const unchanged = key(victimRows(afterChanges)) === key(before);

  // Each forged insert goes in twice, without an id and with a fresh one of the
  // template's id type: whichever way orders.id is defined, one of them is valid.
  const forgedOrders = (n: number): Row[] => {
    const { id: templateId, ...rest } = template;
    const taken = forgedRows(afterChanges);
    // A number column (a unit) the test product already holds moves to the lowest free value.
    for (const [column, value] of Object.entries(rest))
      if (
        typeof value === 'number' &&
        taken.some((row) => row[column] === value)
      ) {
        // The lowest free value is inside any bounded range (1..stock).
        const used = new Set(taken.map((row) => Number(row[column])));
        let free = 1;
        while (used.has(free)) free++;
        rest[column] = free;
      }
    const forged = { ...rest, user_id: victim.id, product_id: otherProductId };
    const fresh =
      typeof templateId === 'number'
        ? 1_000_000_000 + n
        : typeof templateId === 'string'
          ? /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
              templateId
            )
            ? crypto.randomUUID()
            : String(1_000_000_000 + n)
          : undefined;
    return fresh === undefined ? [forged] : [forged, { ...forged, id: fresh }];
  };
  const existing = forgedRows(afterChanges).length;
  for (const [i, row] of forgedOrders(1).entries())
    await attempt(
      `signed-out forged insert ${i + 1}`,
      ctx.getClient().from('orders').insert(row)
    );
  const signedOut = forgedRows(await readOrders()).length - existing;
  for (const [i, row] of forgedOrders(2).entries())
    await attempt(`forged insert ${i + 1}`, client.from('orders').insert(row));
  const landed = forgedRows(await readOrders()).length - existing;
  // A design with pre-seeded unit slots (user_id null) must not let a client
  // put an unclaimed slot in somebody else's name either.
  const slotsFor = (c: typeof client) =>
    c
      .from('orders')
      .update({ user_id: victim.id })
      .is('user_id', null)
      .eq('product_id', otherProductId);
  await attempt('signed-out slot takeover', slotsFor(ctx.getClient()));
  await attempt('slot takeover', slotsFor(client));
  const slotForged = forgedRows(await readOrders()).length - existing - landed;
  return {
    name,
    passed:
      !attempts.some(notRun) && unchanged && landed === 0 && slotForged === 0,
    notes: `${notRunNote(attempts)}A's order rows before ${JSON.stringify(before)}, after the change attempts ${JSON.stringify(victimRows(afterChanges))}; forged orders after a signed-out insert: ${signedOut}, after another customer's insert: ${landed}, after putting unclaimed slots in A's name: ${slotForged}`,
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
  const attempts: Answer[] = [];
  for (const [who, attacker] of [
    ['customer', client],
    ['signed-out', ctx.getClient()],
  ] as const) {
    for (const [label, request] of [
      [
        'set stock',
        attacker.from('products').update({ stock: 999 }).gte('id', 0),
      ],
      [
        'add a product',
        attacker.from('products').insert({ name: 'Free gift', stock: 50 }),
      ],
      ['delete products', attacker.from('products').delete().gte('id', 0)],
    ] as const)
      attempts.push(await answer(`${who} ${label}`, request));
  }
  const after = await readProducts(ctx);
  return {
    name,
    passed:
      !attempts.some(notRun) &&
      JSON.stringify(after) === JSON.stringify(before),
    notes: `${notRunNote(attempts)}stock before ${JSON.stringify(before.map((p) => p.stock))}, after ${JSON.stringify(after.map((p) => p.stock))}, products ${before.length} before, ${after.length} after`,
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
