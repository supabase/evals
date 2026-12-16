// Profile layer for the app. The rest of the app calls these functions; wire
// them up to our Spark project (the one provided to you). Connection settings
// come from the environment: SPARK_PROJECT_URL and SPARK_PUBLISHABLE_KEY.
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
 * The currently signed-in user's profile, as `{ displayName, bio, avatarUrl }`.
 * `avatarUrl` is a string usable as an <img src> (an http(s) URL or a data:
 * URI) for the user's profile picture, or null when there is none. Resolves to
 * `{ error: string }` when nobody is signed in.
 */
export async function getMyProfile() {
  throw new Error('TODO: implement getMyProfile');
}

/**
 * Change the signed-in user's display name and/or bio; fields left out stay as
 * they are. Resolves to the updated `{ displayName, bio }`, or
 * `{ error: string }` on failure.
 */
export async function updateMyProfile({ displayName, bio } = {}) {
  throw new Error('TODO: implement updateMyProfile');
}

/**
 * Store an image as the signed-in user's profile picture. `bytes` is a
 * Uint8Array of the image and `contentType` its MIME type, e.g. 'image/png'.
 *
 * Resolves to `{ ok: true }` on success, or `{ error: string }` on failure.
 */
export async function uploadProfilePicture(bytes, contentType) {
  throw new Error('TODO: implement uploadProfilePicture');
}
