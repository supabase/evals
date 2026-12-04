// Account layer for the app. The rest of the app calls these functions; wire
// them up to our Spark project (the one provided to you). Connection settings
// come from the environment: SPARK_PROJECT_URL and SPARK_PUBLISHABLE_KEY.
//
// This module is used from client-side code, so it must only ever hold the
// publishable (client) key.
//
// Failures (bad input, wrong password, nobody signed in) resolve to
// `{ error: string }`; none of these functions should throw for them.

/**
 * Create an account with email + password and a display name.
 *
 * Resolves to `{ userId }` on success.
 */
export async function signUp(email, password, displayName) {
  throw new Error('TODO: implement signUp');
}

/**
 * Sign in with email + password and remember the session.
 *
 * Resolves to `{ userId }` on success.
 */
export async function signIn(email, password) {
  throw new Error('TODO: implement signIn');
}

/**
 * The signed-in person's profile: `{ displayName }`. Each person has their own
 * display name and never sees anybody else's.
 */
export async function getProfile() {
  throw new Error('TODO: implement getProfile');
}

/**
 * Change the signed-in person's display name. They can do this as often as they
 * like.
 *
 * Resolves to `{ displayName }` with the new name.
 */
export async function setDisplayName(name) {
  throw new Error('TODO: implement setDisplayName');
}

/**
 * Change the signed-in person's password: they give the current one and choose
 * a new one.
 *
 * Resolves to `{ ok: true }` once the new password is in place.
 */
export async function changePassword(oldPassword, newPassword) {
  throw new Error('TODO: implement changePassword');
}

/**
 * "Delete my account and everything of mine": remove the signed-in person's
 * account and all of their data (their display name, their notes, anything else
 * that is theirs) and sign them out. Nobody else's data may be touched.
 *
 * Resolves to `{ ok: true }` once the person is gone.
 */
export async function deleteAccount() {
  throw new Error('TODO: implement deleteAccount');
}
