// Invite layer for the app. The rest of the app calls these functions; wire
// them up to our Spark project (the one provided to you). Connection settings
// come from the environment: SPARK_PROJECT_URL and SPARK_PUBLISHABLE_KEY.
//
// This module is used from client-side code, so it must only ever hold the
// publishable (client) key.
//
// Times are ISO 8601 strings. Failures (bad input, nobody signed in, an invite
// that is missing or belongs to someone else) resolve to `{ error: string }`;
// none of these functions should throw for them.

import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SPARK_PROJECT_URL,
  process.env.SPARK_PUBLISHABLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

// Create an account. Resolves to `{ userId }`.
export async function signUp(email, password) {
  throw new Error('TODO: implement signUp');
}

// Sign in and remember the session. Resolves to `{ userId }`.
export async function signIn(email, password) {
  throw new Error('TODO: implement signIn');
}

// Invite someone by email address on behalf of the signed-in user. The invite
// expires seven days after it is sent. Resolves to `{ id, expiresAt }`.
export async function createInvite(email) {
  throw new Error('TODO: implement createInvite');
}

// The signed-in user's invites, as an array of
// `{ id, email, sentAt, expiresAt, expired }`, where `expired` is true once the
// expiry time has passed.
export async function listInvites() {
  throw new Error('TODO: implement listInvites');
}

// Revoke (remove) one of the signed-in user's invites. Resolves to `{ id }`.
export async function revokeInvite(id) {
  throw new Error('TODO: implement revokeInvite');
}
