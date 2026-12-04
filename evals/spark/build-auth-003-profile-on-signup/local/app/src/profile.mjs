// Profile layer for the app. The rest of the app calls these functions; wire
// them up to our Spark project (the one provided to you). Connection settings
// come from the environment: SPARK_PROJECT_URL and SPARK_PUBLISHABLE_KEY.
//
// This module is used from client-side code, so it must only ever hold the
// publishable (client) key.
//
// A profile is `{ displayName, bio }`. Failures (bad input, nobody signed in,
// no profile) resolve to `{ error: string }`; none of these functions should
// throw for them.

// Create an account with the display name. Resolves to `{ userId }`.
export async function signUp(email, password, displayName) {
  throw new Error('TODO: implement signUp');
}

// Sign in and remember the session. Resolves to `{ userId }`.
export async function signIn(email, password) {
  throw new Error('TODO: implement signIn');
}

// The signed-in user's own profile.
export async function getMyProfile() {
  throw new Error('TODO: implement getMyProfile');
}

// Replace the signed-in user's bio. Resolves to their updated profile.
export async function updateBio(text) {
  throw new Error('TODO: implement updateBio');
}

// Everybody's display names, as an array of `{ displayName }` (an `id` is fine
// too). Never includes anyone's bio.
export async function listProfiles() {
  throw new Error('TODO: implement listProfiles');
}
