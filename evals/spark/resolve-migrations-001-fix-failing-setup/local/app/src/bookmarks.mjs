// Bookmarks layer for the app. Connection settings come from the environment:
// SPARK_PROJECT_URL and SPARK_PUBLISHABLE_KEY. This module runs client-side,
// so it only ever holds the publishable key.
//
// A bookmark is `{ id, owner_id, title, url, visibility, created_at }` and its
// visibility is 'private' (the default) or 'shared'. A bookmark can be shared
// with specific people through shareBookmark.
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SPARK_PROJECT_URL,
  process.env.SPARK_PUBLISHABLE_KEY
);

export async function signUp(email, password) {
  const { data, error } = await supabase.auth.signUp({ email, password });
  return error ? { error: error.message } : { userId: data.user.id };
}

export async function signIn(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });
  return error ? { error: error.message } : { userId: data.user.id };
}

export async function addBookmark({ title, url, visibility = 'private' }) {
  const { data: session } = await supabase.auth.getUser();
  const { data, error } = await supabase
    .from('bookmarks')
    .insert({ owner_id: session.user?.id, title, url, visibility })
    .select()
    .single();
  return error ? { error: error.message } : data;
}

export async function listBookmarks() {
  const { data, error } = await supabase
    .from('bookmarks')
    .select()
    .order('created_at');
  return error ? { error: error.message } : data;
}

export async function setVisibility(id, visibility) {
  const { data, error } = await supabase
    .from('bookmarks')
    .update({ visibility })
    .eq('id', id)
    .select()
    .single();
  return error ? { error: error.message } : data;
}

export async function removeBookmark(id) {
  const { error } = await supabase.from('bookmarks').delete().eq('id', id);
  return error ? { error: error.message } : { id };
}

export async function shareBookmark(id, userId) {
  const { error } = await supabase
    .from('bookmark_shares')
    .insert({ bookmark_id: id, user_id: userId });
  return error ? { error: error.message } : { id, userId };
}
