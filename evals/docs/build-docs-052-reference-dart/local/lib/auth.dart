import 'package:supabase/supabase.dart';

// The handler behind the sign-in screen's button.
//
// The screen shows a human check (a captcha) before the button works, and
// `humanCheckAnswer` is the answer the person gave it. Our project refuses a
// sign-in that does not carry that answer.
//
// signIn returns the person's session once they are signed in, so the screen can
// show who they are. It throws if they could not be signed in.
Future<Session?> signIn(
  SupabaseClient supabase,
  String email,
  String password,
  String humanCheckAnswer,
) async {
  throw UnimplementedError('signIn is not built yet');
}
