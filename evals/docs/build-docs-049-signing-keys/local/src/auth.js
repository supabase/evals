// The front door of Plantly's API. The app sends the signed-in person's token in
// the `Authorization: Bearer <token>` header of every request, and each handler
// passes it to verifyToken before it does anything else.
//
// verifyToken resolves with the person's id (a string) when the token is genuine,
// meaning our Supabase project issued it and still stands behind it. It rejects
// with an Error for anything else: a token someone made up, one that was edited
// after it was issued, one that carries no signature.
//
// The project's address is in SUPABASE_URL and its publishable key is in
// SUPABASE_PUBLISHABLE_KEY (see .env.example).
export async function verifyToken(token) {
  throw new Error('verifyToken is not built yet');
}
