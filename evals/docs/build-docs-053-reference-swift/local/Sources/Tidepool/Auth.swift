import Supabase

// What the sign-in screen is told when the email and password do not match an
// account, so it can say "wrong email or password".
enum SignInFailure: Error {
    case wrongPassword
}

// The handler behind the sign-in screen's button.
//
// signIn returns the person's session once they are signed in, so the screen can
// show who they are. When the email and password do not match an account it
// throws SignInFailure.wrongPassword. Any other failure goes through as it is.
func signIn(supabase: SupabaseClient, email: String, password: String) async throws -> Session {
    fatalError("signIn is not built yet")
}
