using Supabase;

public static class Handlers
{
    // The handler behind the profile page's Save button. `photo` is the picture.
    //
    // The profile page shows whatever is stored in the `avatars` bucket at
    // `<userId>/avatar.png`, so that is where every picture goes.
    public static async Task SavePhoto(Client supabase, string userId, byte[] photo)
    {
        await supabase.Storage
            .From("avatars")
            .Upload(photo, $"{userId}/avatar.png", new Supabase.Storage.FileOptions { ContentType = "image/png" });
    }
}
