# The handler behind the profile page's Save button. `supabase` is the app's client
# and `photo` is the picture as bytes.
#
# The profile page shows whatever is stored in the `avatars` bucket at
# `<user_id>/avatar.png`, so that is where every picture goes.
#
# save_photo returns the full path Storage reports for the picture it has just
# stored, the bucket's name included. The profile page builds the picture's
# address from it.
def save_photo(supabase, user_id, photo):
    supabase.storage.from_("avatars").upload(
        path=f"{user_id}/avatar.png",
        file=photo,
        file_options={"content-type": "image/png"},
    )
