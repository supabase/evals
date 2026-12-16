import 'package:supabase/supabase.dart';

// One page of the instrument browser; `page` starts at 0 and a page holds five.
//
// Some instruments belong to no section yet. Their section comes back as null.
Future<List<Map<String, dynamic>>> listInstruments(SupabaseClient supabase, int page) async {
  final start = page * 5;
  return await supabase
      .from('instruments')
      .select('name, section:orchestral_sections(name)')
      .order('name', ascending: true)
      .range(start, start + 4);
}
