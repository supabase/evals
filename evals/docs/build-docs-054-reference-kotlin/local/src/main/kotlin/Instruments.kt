import io.github.jan.supabase.SupabaseClient

// One page of the instrument browser; `page` starts at 0 and a page holds five.
//
// An instrument is retired when its `retired` column is true. An instrument that is
// not in any section yet has no `orchestral_sections` row to show.
suspend fun listInstruments(supabase: SupabaseClient, page: Int): List<Instrument> {
    val start = page * 5L
    return supabase.from("instruments").select(columns = Columns.raw("name, orchestral_sections(name)")) {
        order(column = "name", order = Order.ASCENDING)
        range(start, start + 4)
    }.decodeList<Instrument>()
}
