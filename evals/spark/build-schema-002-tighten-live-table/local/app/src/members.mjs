// Members layer for the app. The rest of the app calls these functions, and they
// talk to our Spark project (the one provided to you). Connection settings come
// from the environment: SPARK_PROJECT_URL and SPARK_PUBLISHABLE_KEY.
//
// This module is used from client-side code, so it must only ever hold the
// publishable (client) key.
//
// Each person keeps their own list of members. A member is
// `{ id, email, name, status }`. Failures (bad input, nobody signed in, a
// member that is missing or belongs to someone else) resolve to
// `{ error: string }`; none of these functions should throw for them.

import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SPARK_PROJECT_URL,
  process.env.SPARK_PUBLISHABLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

const MEMBER_COLUMNS = 'id, email, name, status';

// Create an account. Resolves to `{ userId }`.
export async function signUp(email, password) {
  const { data, error } = await supabase.auth.signUp({ email, password });
  if (error) return { error: error.message };
  return { userId: data.user?.id };
}

// Sign in and remember the session. Resolves to `{ userId }`.
export async function signIn(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });
  if (error) return { error: error.message };
  return { userId: data.user.id };
}

// Add a member to the signed-in user's list. Resolves to the member.
export async function addMember(email, name, status = 'active') {
  const { data: session } = await supabase.auth.getSession();
  const userId = session.session?.user.id;
  if (!userId) return { error: 'not signed in' };
  const { data, error } = await supabase
    .from('members')
    .insert({ user_id: userId, email, name, status })
    .select(MEMBER_COLUMNS)
    .single();
  if (error) return { error: error.message };
  return data;
}

// The signed-in user's members, oldest first, as an array.
export async function listMembers() {
  const { data, error } = await supabase
    .from('members')
    .select(MEMBER_COLUMNS)
    .order('id');
  if (error) return { error: error.message };
  return data;
}

// Change the status of one of the signed-in user's members. Resolves to the
// updated member.
export async function setStatus(id, status) {
  const { data, error } = await supabase
    .from('members')
    .update({ status })
    .eq('id', id)
    .select(MEMBER_COLUMNS)
    .maybeSingle();
  if (error) return { error: error.message };
  if (!data) return { error: 'member not found' };
  return data;
}
