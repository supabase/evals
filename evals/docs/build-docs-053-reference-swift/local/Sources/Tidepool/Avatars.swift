import Foundation
import Supabase

// The handler behind the profile page's Save button. `photo` is the picture.
//
// The profile page shows whatever is stored in the `avatars` bucket at
// `<userId>/avatar.png`, so that is where every picture goes.
func savePhoto(supabase: SupabaseClient, userId: String, photo: Data) async throws {
    try await supabase.storage
        .from("avatars")
        .upload(
            path: "\(userId)/avatar.png",
            file: photo,
            options: FileOptions(contentType: "image/png")
        )
}
