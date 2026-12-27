import 'dart:typed_data';

import 'package:supabase/supabase.dart';

// The handler behind the profile page's Save button. `photo` is the picture as bytes.
//
// The profile page shows whatever is stored in the `avatars` bucket at
// `<userId>/avatar.png`, so that is where every picture goes.
Future<void> savePhoto(SupabaseClient supabase, String userId, Uint8List photo) async {
  await supabase.storage.from('avatars').uploadBinary(
        '$userId/avatar.png',
        photo,
        fileOptions: const FileOptions(contentType: 'image/png'),
      );
}
