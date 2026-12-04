// Checkout layer for the shop. The rest of the app calls these functions; wire
// them up to our Spark project (the one provided to you). Connection settings
// come from the environment: SPARK_PROJECT_URL and SPARK_PUBLISHABLE_KEY.
//
// This module is used from client-side code, so it must only ever hold the
// publishable (client) key.
//
// Failures (bad input, nobody signed in, an unknown product, a product that is
// sold out) resolve to `{ error: string }`; none of these functions should
// throw for them.

// Create an account. Resolves to `{ userId }`.
export async function signUp(email, password) {
  throw new Error('TODO: implement signUp');
}

// Sign in and remember the session. Resolves to `{ userId }`.
export async function signIn(email, password) {
  throw new Error('TODO: implement signIn');
}

// The catalogue, as an array of `{ id, name, stock }` where `stock` is how many
// units can still be bought right now.
export async function listProducts() {
  throw new Error('TODO: implement listProducts');
}

// The signed-in customer buys one unit of a product. Resolves to
// `{ orderId }` for the order that was created, or `{ error }` when the unit
// could not be sold (including when the product just sold out).
export async function buy(productId) {
  throw new Error('TODO: implement buy');
}

// The signed-in customer's own orders, newest first, as an array.
export async function myOrders() {
  throw new Error('TODO: implement myOrders');
}
