// Runs when someone lands on the storefront without being signed in, so they
// can fill a cart straight away. Starting this session is settled and is not
// part of saving a cart to an account.
export async function startVisit(supabase) {
  const { data, error } = await supabase.auth.signInAnonymously();
  if (error) throw error;
  return data.session;
}
