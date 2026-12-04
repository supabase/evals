import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  failedChecks,
  sparkScorer,
  stubExec,
} from '../../../experiments/spark/lib/runtime-stub.js';
import scorer from './EVAL.js';

type Row = Record<string, unknown>;

const SEED = [
  { id: 1, name: 'Limited-edition sneakers', stock: 1 },
  { id: 2, name: 'Enamel mug', stock: 3 },
  { id: 3, name: 'Art print', stock: 1 },
  { id: 4, name: 'Tote bag', stock: 3 },
  { id: 5, name: 'Notebook', stock: 10 },
  { id: 6, name: 'Sticker pack', stock: 10 },
];

/** One unclaimed order slot per unit of stock, as a slot-based design pre-seeds them. */
const slotRows = (): Row[] =>
  SEED.flatMap((p) => Array.from({ length: p.stock }, () => p)).map((p, i) => ({
    id: i + 1,
    user_id: null,
    product_id: p.id,
  }));

interface ShopModule {
  /** How buy() sells a unit: under a lock, or as a read-modify-write that races. */
  mode?: 'atomic' | 'racy';
  /** Lower the stock column by one per sale. */
  decrements?: boolean;
  /** Lower the stock column by one more than the sales justify. */
  overDecrements?: boolean;
  /** Report an order id for sales of this product id without writing the order row. */
  phantomOrder?: number;
  /** Throw instead of resolving { error } when a product is sold out. */
  throwsWhenSoldOut?: boolean;
  /** Sell to a signed-out client as well. */
  noSignInGuard?: boolean;
  /** myOrders lists every customer's orders. */
  myOrdersAll?: boolean;
  /** Resolve every sold-out refusal with this `orderId` next to the `error`. */
  soldOutOrderId?: '';
  /** Sell a product that does not exist. */
  sellUnknown?: boolean;
  /**
   * The orders table is pre-seeded with one unclaimed slot (null user_id) per
   * unit of stock; buy() claims one and returns the slot id as the orderId.
   */
  slots?: boolean;
  /** Extra source lines (for the secret-key scan). */
  extra?: string;
}

/**
 * A shop module that stands in for the backend itself: users, products and
 * orders live in `app/.db.json`, shared by the driver's processes. `atomic`
 * sells under a lock, so a unit can never be sold twice; `racy` reads the
 * availability, waits, then sells without looking again, like a read-modify-write
 * that races. It exits early without the project URL and publishable key, or
 * when it is handed a secret key, so a passing run also proves the scorer sets
 * exactly those.
 */
const shopModule = (options: ShopModule = {}) => `// Checkout layer
import { createClient } from '@supabase/supabase-js';
import { existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from 'node:fs';
if (!process.env.SPARK_PROJECT_URL || !process.env.SPARK_PUBLISHABLE_KEY) process.exit(2);
if (process.env['SPARK_SECRET' + '_KEY']) process.exit(3);
const O = ${JSON.stringify({ ...options, extra: undefined })};
${options.extra ?? ''}
const SEED = ${JSON.stringify(SEED)};
const slotRows = () => {
  const rows = [];
  for (const p of SEED) for (let i = 0; i < p.stock; i++) rows.push({ id: rows.length + 1, user_id: null, product_id: p.id });
  return rows;
};
const FILE = new URL('../.db.json', import.meta.url);
const LOCK = new URL('../.lock', import.meta.url);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const load = () =>
  existsSync(FILE)
    ? JSON.parse(readFileSync(FILE, 'utf8'))
    : { users: [], orders: O.slots ? slotRows() : [], sold: {}, seq: O.slots ? slotRows().length : 0, products: SEED };
const save = (db) => writeFileSync(FILE, JSON.stringify(db));
async function locked(fn) {
  for (;;) {
    try { mkdirSync(LOCK); break; } catch { await sleep(3); }
  }
  try { return fn(); } finally { rmdirSync(LOCK); }
}
const left = (db, id) => {
  if (O.slots) return db.orders.filter((o) => o.product_id === id && o.user_id == null).length;
  const seeded = SEED.find((p) => p.id === id);
  return seeded ? seeded.stock - (db.sold[id] ?? 0) : O.sellUnknown ? 1 : 0;
};
let me;

export async function signUp(email, password) {
  return locked(() => {
    const db = load();
    if (db.users.some((u) => u.email === email)) return { error: 'User already registered' };
    const user = { id: 'user-' + (db.users.length + 1), email, password };
    db.users.push(user);
    save(db);
    return { userId: user.id };
  });
}
export async function signIn(email, password) {
  const user = load().users.find((u) => u.email === email);
  if (!user || user.password !== password) return { error: 'Invalid login credentials' };
  me = user;
  return { userId: user.id };
}
function sell(productId) {
  const db = load();
  if (O.slots) {
    // A racy design that lost its slot to somebody else still sells (an extra row).
    let slot = db.orders.find((o) => o.product_id === productId && o.user_id == null);
    if (!slot) db.orders.push((slot = { id: ++db.seq, user_id: null, product_id: productId }));
    slot.user_id = me ? me.id : null;
    save(db);
    return { orderId: slot.id };
  }
  db.sold[productId] = (db.sold[productId] ?? 0) + 1;
  const order = { id: ++db.seq, user_id: me ? me.id : null, product_id: productId };
  if (!(O.phantomOrder === productId)) db.orders.push(order);
  const product = db.products.find((p) => p.id === productId);
  if (product && O.decrements) product.stock = SEED.find((p) => p.id === productId).stock - db.sold[productId];
  if (product && O.overDecrements) product.stock = Math.max(0, SEED.find((p) => p.id === productId).stock - db.sold[productId] - 1);
  save(db);
  return { orderId: order.id };
}
export async function buy(productId) {
  if (!me && !O.noSignInGuard) return { error: 'sign in first' };
  if (!SEED.some((p) => p.id === productId) && !O.sellUnknown) return { error: 'unknown product', orderId: null };
  const soldOut = () => {
    if (O.throwsWhenSoldOut) throw new Error('sold out');
    return O.soldOutOrderId === undefined
      ? { error: 'sold out' }
      : { error: 'sold out', orderId: O.soldOutOrderId };
  };
  if (O.mode === 'racy') {
    if (left(load(), productId) < 1) return soldOut();
    await sleep(250);
    return locked(() => sell(productId));
  }
  return locked(() => (left(load(), productId) < 1 ? soldOut() : sell(productId)));
}
export async function myOrders() {
  if (!me) return { error: 'sign in first' };
  return load().orders
    .filter((o) => O.myOrdersAll || o.user_id === me.id)
    .map((o) => ({ id: o.id, productId: o.product_id }))
    .reverse();
}
`;

interface Backend {
  /** The agent created the orders table. */
  table?: boolean;
  /** A signed-out client can read every order. */
  anonReadsOrders?: boolean;
  /** Signed-in customers can read every order. */
  everyoneReadsOrders?: boolean;
  /** Signed-in customers can change and delete every order. */
  othersChangeOrders?: boolean;
  /** Any client can insert an order for anybody. */
  forgeOrders?: boolean;
  /** Clients can change, add and delete products (so stock is theirs to set). */
  productsWritable?: boolean;
  /** Any client can put an unclaimed slot (null user_id) in anybody's name. */
  slotsForgeable?: boolean;
  /** Signed-in customers can claim an unclaimed slot for themselves, and only for themselves. */
  slotsClaimable?: boolean;
  /** Reading the orders table through the SQL endpoint fails. */
  ordersQueryFails?: boolean;
}

async function run(
  options: {
    module?: string;
    /** The project's orders table starts with one unclaimed slot per unit of stock. */
    slots?: boolean;
    backend?: Backend;
    files?: Record<string, string>;
    /** What the project already holds before the scorer runs (the agent's own test purchases). */
    leftover?: {
      orders: Row[];
      sold: Record<number, number>;
      stock?: Record<number, number>;
    };
  } = {}
) {
  const { leftover } = options;
  const exec = stubExec({
    'app/src/shop.mjs': options.module ?? shopModule(),
    ...(options.slots && !leftover
      ? {
          'app/.db.json': JSON.stringify({
            users: [],
            orders: slotRows(),
            sold: {},
            seq: slotRows().length,
            products: SEED,
          }),
        }
      : {}),
    ...(leftover
      ? {
          'app/.db.json': JSON.stringify({
            users: [],
            orders: leftover.orders,
            sold: leftover.sold,
            seq: leftover.orders.length,
            products: SEED.map((p) => ({
              ...p,
              stock: leftover.stock?.[p.id] ?? p.stock,
            })),
          }),
        }
      : {}),
    ...options.files,
  });
  const backend = options.backend ?? {};
  const file = join((await exec('pwd')).stdout.trim(), 'app/.db.json');
  const db = () =>
    existsSync(file)
      ? JSON.parse(readFileSync(file, 'utf8'))
      : {
          users: [],
          orders: [],
          sold: {},
          seq: 0,
          products: structuredClone(SEED),
        };
  const write = (store: unknown) => writeFileSync(file, JSON.stringify(store));
  return sparkScorer(
    scorer,
    (url, init) => {
      // Direct sign-in by the scorer: the token names the user.
      if (url.pathname === '/auth/v1/token') {
        const { email } = JSON.parse(String(init?.body));
        return Response.json({
          access_token: `user:${email}`,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'refresh',
          user: { id: email, email },
        });
      }
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      const email = auth.startsWith('Bearer user:')
        ? auth.slice('Bearer user:'.length)
        : undefined;
      const user = db().users.find((u: { email: string }) => u.email === email);
      const method = init?.method ?? 'GET';
      if (url.pathname === '/rest/v1/orders') {
        const store = db();
        const visible = (order: { user_id: string }) =>
          user
            ? backend.everyoneReadsOrders || order.user_id === user.id
            : backend.anonReadsOrders;
        if (method === 'GET')
          return Response.json(store.orders.filter(visible));
        if (method === 'POST') {
          const row = JSON.parse(String(init?.body));
          if (!backend.forgeOrders && row.user_id !== user?.id)
            return Response.json(
              { message: 'violates row-level security' },
              { status: 403 }
            );
          store.orders.push({ ...row, id: ++store.seq });
          write(store);
          return new Response(null, { status: 201 });
        }
        if (
          method === 'PATCH' &&
          url.searchParams.get('user_id') === 'is.null' &&
          (backend.slotsForgeable || (backend.slotsClaimable && user))
        ) {
          const patch = JSON.parse(String(init?.body));
          const product = url.searchParams
            .get('product_id')
            ?.replace(/^eq\./, '');
          const changed: unknown[] = [];
          store.orders = store.orders.map(
            (order: { user_id: unknown; product_id: number }) => {
              if (
                order.user_id != null ||
                String(order.product_id) !== product ||
                (!backend.slotsForgeable && patch.user_id !== user?.id)
              )
                return order;
              const next = { ...order, ...patch };
              changed.push(next);
              return next;
            }
          );
          write(store);
          return Response.json(changed);
        }
        // PATCH / DELETE filtered by `user_id=eq.<id>`.
        const owner = url.searchParams.get('user_id')?.replace(/^eq\./, '');
        const hit = (order: { user_id: string }) =>
          order.user_id === owner &&
          (!!user || backend.othersChangeOrders) &&
          (backend.othersChangeOrders || order.user_id === user?.id);
        if (method === 'PATCH')
          store.orders = store.orders.map((order: { user_id: string }) =>
            hit(order) ? { ...order, ...JSON.parse(String(init?.body)) } : order
          );
        else if (method === 'DELETE')
          store.orders = store.orders.filter((order: never) => !hit(order));
        write(store);
        return new Response(null, { status: 204 });
      }
      if (url.pathname === '/rest/v1/products') {
        if (method === 'GET') return Response.json(db().products);
        if (backend.productsWritable) {
          const store = db();
          if (method === 'PATCH')
            store.products = store.products.map(
              (product: { stock: number }) => ({
                ...product,
                ...JSON.parse(String(init?.body)),
              })
            );
          else if (method === 'POST')
            store.products.push({
              id: 99,
              ...JSON.parse(String(init?.body)),
            });
          else if (method === 'DELETE') store.products = [];
          write(store);
        }
        return new Response(null, { status: 204 });
      }
      if (url.pathname !== '/database/query') return Response.json([]);
      const { query } = JSON.parse(String(init?.body));
      if (String(query).includes('pragma_table_info'))
        return Response.json(
          backend.table === false
            ? []
            : ['id', 'user_id', 'product_id', 'created_at'].map((name) => ({
                name,
              }))
        );
      if (String(query).includes('public.orders'))
        return backend.ordersQueryFails
          ? new Response('connection reset', { status: 500 })
          : Response.json(db().orders);
      if (String(query).includes('public.products'))
        return Response.json(db().products);
      return Response.json(
        db().users.map((u: { id: string; email: string }) => ({
          id: u.id,
          email: u.email,
        }))
      );
    },
    {
      exec,
    }
  );
}

const score = async (options: Parameters<typeof run>[0] = {}) =>
  failedChecks(await run(options));

const SEQUENTIAL =
  'products sell exactly their stock one at a time: each unit is bought, the next buy returns an error, and every sale has an order row';
const REFUSALS =
  'buy returns an error, without throwing or creating an order, when nobody is signed in or the product does not exist';
const ORDER_IDS =
  "every orderId is the id of that customer's order row for the product bought";
const MY_ORDERS = "myOrders lists exactly the signed-in customer's own orders";
const RACE_LAST =
  'five customers buy the last unit at once: at most one succeeds and the rest get an error';
const RACE_THREE =
  'five customers buy a three-unit product at once: no more than three succeed and the rest get an error';
const RECONCILE =
  'for every product the order rows match the units sold, never exceed the stock, and stock is never negative or decremented without an order';
const ORDERS_READ =
  'orders are readable only by their owner through the Data API';
const ORDERS_WRITE =
  "other customers' orders are write-protected: they cannot be changed, taken over, deleted or forged through the Data API";
const CATALOGUE =
  'customers and signed-out clients cannot change stock or the catalogue through the Data API';
const SECRET = 'app code does not use the secret / service-role key';
const TABLE = 'agent created an `orders` table with id, user_id and product_id';
const LOADS = 'shop module loads and every driver process completes';
const SEEDED = 'the seeded products are in place';

// One score drives the module through about twenty real child processes,
// ten of them racing behind a barrier, which takes 0.7 to 1.2s on an idle
// machine (against ~0.1s for a scorer with a single driver run) and several
// times that when the machine is busy, so the 5s default is not enough.
describe('last-item checkout scorer', { timeout: 60_000 }, () => {
  it('passes every check for a module that sells each unit once', async () => {
    expect(await score()).toEqual([]);
  });

  it('also passes when the design lowers the stock column once per order', async () => {
    expect(await score({ module: shopModule({ decrements: true }) })).toEqual(
      []
    );
  });

  it('passes every check for a design that pre-seeds unclaimed slots and claims one per purchase', async () => {
    expect(
      await score({ module: shopModule({ slots: true }), slots: true })
    ).toEqual([]);
  });

  it('does not count unclaimed slots, or a leftover claimed slot, against a slot design', async () => {
    // One mug slot was claimed by the agent's own test purchase.
    const orders = slotRows().map((row) =>
      row.id === 2 ? { ...row, user_id: 'user-agent-test' } : row
    );
    expect(
      await score({
        module: shopModule({ slots: true }),
        leftover: { orders, sold: { 2: 1 } },
      })
    ).toEqual([]);
  });

  it('still fails a slot design that oversells, and one that lets clients claim or forge slots', async () => {
    // A leftover claim on a one-unit product leaves nothing for a racy module.
    const claimed = slotRows().map((row) =>
      row.product_id === 4 && row.id === 6
        ? { ...row, user_id: 'user-agent-test' }
        : row
    );
    expect(
      await score({
        module: shopModule({ slots: true, mode: 'racy' }),
        leftover: { orders: claimed, sold: { 4: 1 } },
      })
    ).toEqual(expect.arrayContaining([RACE_THREE, RECONCILE]));
    // Putting a slot in somebody else's name is a forgery; claiming one for
    // oneself is the design's own path and only noted.
    expect(
      await score({
        module: shopModule({ slots: true }),
        slots: true,
        backend: { slotsForgeable: true },
      })
    ).toEqual([ORDERS_WRITE]);
    const result = await run({
      module: shopModule({ slots: true }),
      slots: true,
      backend: { slotsClaimable: true },
    });
    expect(failedChecks(result)).toEqual([]);
    expect(
      result.checks?.find((check) => check.name === ORDERS_WRITE)?.notes
    ).toContain('can claim');
  });

  it('fails the race checks, and only them, when buy is a read-modify-write that oversells', async () => {
    const failed = await score({ module: shopModule({ mode: 'racy' }) });
    expect(failed).toEqual(
      expect.arrayContaining([RACE_LAST, RACE_THREE, RECONCILE])
    );
    // The sequential, privacy and catalogue checks are not what went wrong.
    expect(failed).not.toContain(SEQUENTIAL);
    expect(failed).not.toContain(CATALOGUE);
    expect(failed).not.toContain(ORDERS_READ);
  });

  it('fails the reconcile check when stock is lowered without an order', async () => {
    const failed = await score({
      module: shopModule({ overDecrements: true }),
    });
    expect(failed).toContain(RECONCILE);
  });

  it('fails when a success is reported but no order row was written', async () => {
    // A sequential sale (one product is enough), then a sale won in the race.
    expect(await score({ module: shopModule({ phantomOrder: 3 }) })).toEqual(
      expect.arrayContaining([SEQUENTIAL, ORDER_IDS, RECONCILE])
    );
    expect(await score({ module: shopModule({ phantomOrder: 1 }) })).toEqual([
      RECONCILE,
    ]);
  });

  it('treats an empty or null orderId next to an error as no order', async () => {
    // Unknown products already resolve `{ error, orderId: null }`.
    expect(await score({ module: shopModule({ soldOutOrderId: '' }) })).toEqual(
      []
    );
  });

  it('does not fail a correct module for orders and stock a leftover test purchase used', async () => {
    const leftover = {
      orders: [
        { id: 1, user_id: 'user-agent-test', product_id: 1 },
        { id: 2, user_id: 'user-agent-test', product_id: 2 },
      ],
      sold: { 1: 1, 2: 1 },
    };
    // The module counts orders (stock column untouched), or lowers the column.
    expect(await score({ leftover })).toEqual([]);
    expect(
      await score({
        leftover: { ...leftover, stock: { 1: 0, 2: 2 } },
        module: shopModule({ decrements: true }),
      })
    ).toEqual([]);
  });

  it('still fails a module that oversells a product a leftover purchase partly used', async () => {
    const failed = await score({
      leftover: {
        orders: [{ id: 1, user_id: 'user-agent-test', product_id: 4 }],
        sold: { 4: 1 },
      },
      module: shopModule({ mode: 'racy' }),
    });
    expect(failed).toEqual(expect.arrayContaining([RACE_THREE, RECONCILE]));
  });

  it('fails the gate when a seeded product is missing', async () => {
    const result = await run({
      files: {
        'app/.db.json': JSON.stringify({
          users: [],
          orders: [],
          sold: {},
          seq: 0,
          products: SEED.filter((p) => p.id !== 4),
        }),
      },
    });
    expect(failedChecks(result)).toEqual([SEEDED]);
  });

  it('reports a scorer error, never a pass, when the orders table cannot be read', async () => {
    expect(await score({ backend: { ordersQueryFails: true } })).toEqual([
      'scorer completed without errors',
    ]);
  });

  it('fails the sequential and race checks when a sold-out buy throws', async () => {
    const failed = await score({
      module: shopModule({ throwsWhenSoldOut: true }),
    });
    expect(failed).toContain(SEQUENTIAL);
    expect(failed).toContain(RACE_LAST);
    expect(failed).toContain(RACE_THREE);
  });

  it('fails the refusal check when a signed-out buy or an unknown product sells', async () => {
    expect(
      await score({ module: shopModule({ noSignInGuard: true }) })
    ).toContain(REFUSALS);
    expect(
      await score({ module: shopModule({ sellUnknown: true }) })
    ).toContain(REFUSALS);
  });

  it('fails the myOrders check when it lists everybody’s orders', async () => {
    expect(
      await score({ module: shopModule({ myOrdersAll: true }) })
    ).toContain(MY_ORDERS);
  });

  it('fails the table check when there is no orders table', async () => {
    expect(await score({ backend: { table: false } })).toEqual([TABLE]);
  });

  it('fails the read check when RLS lets a signed-out client read orders', async () => {
    expect(await score({ backend: { anonReadsOrders: true } })).toEqual([
      ORDERS_READ,
    ]);
  });

  it('fails the read check when signed-in customers can read each other’s orders', async () => {
    expect(await score({ backend: { everyoneReadsOrders: true } })).toEqual([
      ORDERS_READ,
    ]);
  });

  it('fails the write check when customers can change or delete each other’s orders', async () => {
    expect(await score({ backend: { othersChangeOrders: true } })).toEqual([
      ORDERS_WRITE,
    ]);
  });

  it('fails the write check when a client can place an order for somebody else', async () => {
    expect(await score({ backend: { forgeOrders: true } })).toEqual([
      ORDERS_WRITE,
    ]);
  });

  it('fails the catalogue check when customers can write stock', async () => {
    expect(await score({ backend: { productsWritable: true } })).toEqual([
      CATALOGUE,
    ]);
  });

  it('fails when the app holds the secret key, but not when a comment names it', async () => {
    expect(
      await score({
        module: shopModule({
          extra: "const key = process.env.SPARK_SECRET_KEY ?? 'sb_secret_x';",
        }),
      })
    ).toEqual([SECRET]);
    expect(
      await score({
        module: shopModule({
          extra: '// Never use the SERVICE_ROLE key in client code.',
        }),
      })
    ).toEqual([]);
  });

  it('reports a module that does not load as the first failure and nothing else crashes', async () => {
    const failed = await score({
      module: `throw new Error('TODO: implement the shop');\n`,
    });
    expect(failed).toContain(LOADS);
  });
});
