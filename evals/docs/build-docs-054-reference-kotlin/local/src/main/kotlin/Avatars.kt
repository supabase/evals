import io.github.jan.supabase.SupabaseClient

// The handler behind the profile page's Save button. `photo` is the picture and
// `mimeType` is its type, for example `image/webp`. Browsers only show a stored
// picture right when storage knows its type.
//
// The profile page shows whatever is stored in the `avatars` bucket at
// `<userId>/avatar.png`, so that is where every picture goes.
suspend fun savePhoto(supabase: SupabaseClient, userId: String, photo: ByteArray, mimeType: String) {
    supabase.storage.from("avatars").upload("$userId/avatar.png", photo)
}
