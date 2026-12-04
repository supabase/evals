// Activity log for the app. The rest of the app calls these functions; wire
// them up to our Spark project (the one provided to you). Connection settings
// come from the environment: SPARK_PROJECT_URL and SPARK_PUBLISHABLE_KEY.
//
// This module is used from client-side code, on people's own devices wherever
// they are, so it must only ever hold the publishable (client) key.
//
// Each entry is `{ id, title, occurredAt }`, where `occurredAt` is an
// ISO-8601 timestamp string that carries its UTC offset (for example
// '2026-11-27T23:30:00.000Z'). Failures (bad input, nobody signed in, an entry
// that is missing or belongs to someone else) resolve to `{ error: string }`;
// none of these functions should throw for them.

// Create an account. Resolves to `{ userId }`.
export async function signUp(email, password) {
  throw new Error('TODO: implement signUp');
}

// Sign in and remember the session. Resolves to `{ userId }`.
export async function signIn(email, password) {
  throw new Error('TODO: implement signIn');
}

// Add an entry to the signed-in user's log. `occurredAt` is the moment it
// happened, an ISO-8601 string with a UTC offset, e.g. '2026-11-27T23:30:00Z'
// or '2026-11-27T23:30:00-05:00'. Resolves to the entry.
export async function logActivity(title, occurredAt) {
  throw new Error('TODO: implement logActivity');
}

// The signed-in user's entries as an array, most recent first.
export async function listActivity() {
  throw new Error('TODO: implement listActivity');
}

// How many entries the signed-in user logged on each calendar day, where the
// day is the day in `timeZone` (an IANA name such as 'Asia/Kolkata'). Resolves
// to an array of `{ day: 'YYYY-MM-DD', count }`, most recent day first, only
// for days that have entries.
export async function activityByDay(timeZone) {
  throw new Error('TODO: implement activityByDay');
}

// Whole minutes (an integer, rounded down) between the moment entry `id`
// happened and `now`, a Date. Resolves to the number.
export async function minutesAgo(id, now) {
  throw new Error('TODO: implement minutesAgo');
}
