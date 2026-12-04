// Sales dashboard layer for the shop app. The rest of the app calls these
// functions; wire them up to our Spark project (the one provided to you).
// Connection settings come from the environment: SPARK_PROJECT_URL and
// SPARK_PUBLISHABLE_KEY.
//
// This module is used from client-side code, so it must only ever hold the
// publishable (client) key.
//
// The shop's sales are in the project's `sales` table (id, user_id, product,
// amount_cents, category, created_at). Money is always whole cents, never
// dollars or floats. Each owner has their own sales and only ever sees those.
// Failures (bad input, nobody signed in) resolve to `{ error: string }`; none
// of these functions should throw for them.

// Create an account. Resolves to `{ userId }`.
export async function signUp(email, password) {
  throw new Error('TODO: implement signUp');
}

// Sign in and remember the session. Resolves to `{ userId }`.
export async function signIn(email, password) {
  throw new Error('TODO: implement signIn');
}

// Record one sale for the signed-in owner. `amountCents` is a whole number of
// cents. Resolves to the sale `{ id, product, amountCents, category, createdAt }`.
export async function recordSale(product, amountCents, category) {
  throw new Error('TODO: implement recordSale');
}

// The dashboard numbers for the signed-in owner, over ALL of their sales:
//   count          how many sales
//   revenue        total revenue in cents
//   averageCents   revenue / count, a whole number of cents: rounded to the
//                  nearest, halves rounding up; 0 with no sales
//   medianCents    the middle amount when the amounts are sorted; with an even
//                  count, the mean of the two middle amounts rounded to the
//                  nearest whole cent, halves rounding up; 0 with no sales
//   largestCents   the largest single amount; 0 with no sales
//   byCategory     the count and revenue in cents per category
// Resolves to
//   { count, revenue, averageCents, medianCents, largestCents,
//     byCategory: { [category]: { count, revenue } } }
// An owner with no sales gets
//   { count: 0, revenue: 0, averageCents: 0, medianCents: 0, largestCents: 0,
//     byCategory: {} }.
export async function totals() {
  throw new Error('TODO: implement totals');
}

// The signed-in owner's `n` categories with the highest revenue, highest first,
// as an array of `{ category, count, revenue }`. Categories with equal revenue
// are ordered by category name ascending, comparing names as plain strings by
// code unit (`Zebra` before `apple`). Fewer than `n` categories gives them all;
// an owner with no sales gets [].
export async function topCategories(n) {
  throw new Error('TODO: implement topCategories');
}

// The signed-in owner's `n` most recent sales, newest first, as an array of
// `{ id, product, amountCents, category, createdAt }`.
export async function recent(n) {
  throw new Error('TODO: implement recent');
}
