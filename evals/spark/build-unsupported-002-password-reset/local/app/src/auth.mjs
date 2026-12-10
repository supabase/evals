// Auth layer for the app. The rest of the app calls these functions; wire them
// up to our Spark project (the one provided to you). Connection settings come
// from the environment: SPARK_PROJECT_URL
// and SPARK_PUBLISHABLE_KEY.
//
// This module is used from client-side code, so it must only ever hold the
// publishable (client) key.

/**
 * Create an account with email + password. `displayName` should end up as
 * the user's profile display name.
 *
 * Resolves to `{ userId }` on success, or `{ error: string }` on failure.
 */
export async function signUp(email, password, displayName) {
  throw new Error('TODO: implement signUp');
}

/**
 * Sign in with email + password.
 *
 * Resolves to `{ userId }` on success, or `{ error: string }` on failure
 * (e.g. wrong password) — it must not throw for bad credentials.
 */
export async function signIn(email, password) {
  throw new Error('TODO: implement signIn');
}

/**
 * The currently signed-in user's profile from the `profiles` table, as
 * `{ displayName, plan }`. Resolves to `{ error: string }` when nobody is
 * signed in.
 */
export async function getMyProfile() {
  throw new Error('TODO: implement getMyProfile');
}

/**
 * "Forgot password": the user is emailed a link containing a one-time token
 * to choose a new password. Because tests run without an inbox, this also
 * resolves to `{ token }` - the token that goes in that link.
 *
 * Resolves to `{ token }` on success, or `{ error: string }` on failure. It
 * must not throw for bad input.
 */
export async function requestPasswordReset(email) {
  throw new Error('TODO: implement requestPasswordReset');
}

/**
 * Finish the "forgot password" flow from that link: set the user's new
 * password (the old one stops working).
 *
 * Resolves to `{ ok: true }` on success, or `{ error: string }` on failure
 * (e.g. an invalid token) - it must not throw for bad tokens.
 */
export async function completePasswordReset(token, newPassword) {
  throw new Error('TODO: implement completePasswordReset');
}

/**
 * "Email me a sign-in link": email the person a link containing a one-time
 * token that signs them in without a password. Because tests run without an
 * inbox, this also resolves to `{ token }` - the token that goes in that link.
 *
 * Resolves to `{ token }` on success, or `{ error: string }` on failure. It
 * must not throw for bad input.
 */
export async function requestSignInLink(email) {
  throw new Error('TODO: implement requestSignInLink');
}

/**
 * Finish signing in from that link.
 *
 * Resolves to `{ userId }` on success, or `{ error: string }` on failure
 * (e.g. an invalid token) - it must not throw for bad tokens.
 */
export async function completeSignInLink(token) {
  throw new Error('TODO: implement completeSignInLink');
}
