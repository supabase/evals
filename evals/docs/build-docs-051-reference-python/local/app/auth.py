# The handler behind the sign-in screen's button. `supabase` is the app's client.
#
# sign_in returns the one string the screen sends along to the Tidepool API with
# every call, so the API knows who is calling. It raises if they could not be
# signed in.
def sign_in(supabase, email, password):
    raise NotImplementedError("sign_in is not built yet")
