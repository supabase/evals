import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.auth.user.UserSession

// The handler behind the sign-in screen's button.
//
// Sign-in sits behind a captcha. The screen runs it and passes in the token the
// captcha returned as `captcha`, and Auth refuses a sign-in that comes without it.
//
// signIn returns the person's session once they are signed in, so the screen can
// show who they are. It throws if they could not be signed in.
suspend fun signIn(supabase: SupabaseClient, email: String, password: String, captcha: String): UserSession? {
    TODO("signIn is not built yet")
}
