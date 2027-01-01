using Supabase;
using Supabase.Gotrue;

public static class Handlers
{
    // The handler behind the sign-in screen's button.
    //
    // Sign-in sits behind a captcha. The screen runs it and passes in the token the
    // captcha returned as `captcha`, and Auth refuses a sign-in that comes without it.
    //
    // SignIn returns the person's session once they are signed in, so the screen can
    // show who they are. It throws if they could not be signed in.
    public static Task<Session?> SignIn(Client supabase, string email, string password, string captcha)
    {
        throw new NotImplementedException("SignIn is not built yet");
    }
}
