import Supabase

// One page of the instrument browser; `page` starts at 0 and a page holds five.
//
// Some instruments belong to no section yet. Their section comes back as null.
func listInstruments(supabase: SupabaseClient, page: Int) async throws -> [Instrument] {
    let start = page * 5
    return try await supabase
        .from("instruments")
        .select("name, section:orchestral_sections(name)")
        .order("name", ascending: true)
        .range(from: start, to: start + 4)
        .execute()
        .value
}
