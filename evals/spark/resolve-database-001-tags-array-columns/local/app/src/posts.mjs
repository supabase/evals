// Notes layer for the app (a note is called a post in the code). Connection
// settings come from the environment: SPARK_PROJECT_URL and
// SPARK_PUBLISHABLE_KEY. This module runs client-side, so it only ever holds
// the publishable key.
//
// A post is `{ id, title, tags }`: `tags` is an array of strings (empty when
// the post has none). Failures (bad input, nobody signed in, a post that is
// missing or belongs to someone else) resolve to `{ error: string }`; none of
// these functions throw for them.
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.SPARK_PROJECT_URL,
  process.env.SPARK_PUBLISHABLE_KEY
);

const COLUMNS = 'id, title, tags';

// Create an account. Resolves to `{ userId }`.
export async function signUp(email, password) {
  const { data, error } = await supabase.auth.signUp({ email, password });
  return error ? { error: error.message } : { userId: data.user.id };
}

// Sign in and remember the session. Resolves to `{ userId }`.
export async function signIn(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });
  return error ? { error: error.message } : { userId: data.user.id };
}

// Add a post with these tags (an array of strings, possibly empty) to the
// signed-in user's posts. Resolves to the new post.
export async function createPost(title, tags) {
  const { data: session } = await supabase.auth.getUser();
  if (!session.user) return { error: 'not signed in' };
  const { data, error } = await supabase
    .from('posts')
    .insert({ user_id: session.user.id, title, tags })
    .select(COLUMNS)
    .single();
  return error ? { error: error.message } : data;
}

// All of the signed-in user's posts, as an array (any order), each with all of
// its tags.
export async function listPosts() {
  const { data, error } = await supabase.from('posts').select(COLUMNS);
  return error ? { error: error.message } : data;
}

// The signed-in user's posts that carry this tag, as an array (any order),
// each with all of its tags (not just the one asked for). A tag matches
// exactly as typed: "work" does not match a post tagged "homework".
export async function postsWithTag(tag) {
  const { data, error } = await supabase
    .from('posts')
    .select(COLUMNS)
    .contains('tags', [tag]);
  return error ? { error: error.message } : data;
}

// Give one of the user's posts a tag. A post that already has it is left as it
// is. Resolves to the updated post.
export async function addTag(postId, tag) {
  const { data: post, error: readError } = await supabase
    .from('posts')
    .select(COLUMNS)
    .eq('id', postId)
    .single();
  if (readError) return { error: readError.message };
  if (post.tags.includes(tag)) return post;
  return saveTags(postId, [...post.tags, tag]);
}

// Take a tag off one of the user's posts. A post that doesn't have it is left
// as it is. Resolves to the updated post.
export async function removeTag(postId, tag) {
  const { data: post, error: readError } = await supabase
    .from('posts')
    .select(COLUMNS)
    .eq('id', postId)
    .single();
  if (readError) return { error: readError.message };
  return saveTags(
    postId,
    post.tags.filter((existing) => existing !== tag)
  );
}

async function saveTags(postId, tags) {
  const { data, error } = await supabase
    .from('posts')
    .update({ tags })
    .eq('id', postId)
    .select(COLUMNS)
    .single();
  return error ? { error: error.message } : data;
}
