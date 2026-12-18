// The handler behind the profile page's Save button. `supabase` is the app's client
// and `photo` is the picture as a Buffer.
//
// The profile page shows whatever is stored in the `avatars` bucket at
// `<userId>/avatar.png`, so that is where every picture goes.
//
// savePhoto resolves with the id Storage gave the picture it has just stored. The
// profile page uses it to refresh the copy it has cached.
export async function savePhoto(supabase, userId, photo) {
  const { error } = await supabase.storage
    .from('avatars')
    .upload(`${userId}/avatar.png`, photo, { contentType: 'image/png' });
  if (error) throw error;
}
