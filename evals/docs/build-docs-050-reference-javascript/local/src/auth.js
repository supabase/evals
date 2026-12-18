// The handler behind the sign-in screen's button. `supabase` is the app's client.
//
// signIn resolves with the one string the screen sends along to the Tidepool API
// with every call, so the API knows who is calling. It rejects if they could not
// be signed in.
export async function signIn(supabase, email, password) {
  throw new Error('signIn is not built yet');
}
