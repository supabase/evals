using Supabase;
using Supabase.Postgrest;

public static class Handlers
{
    // One page of the instrument browser; `page` starts at 0 and a page holds five.
    //
    // An instrument that is not in any section yet has no `orchestral_sections` row
    // to show, so its `section` comes back empty.
    public static async Task<List<Instrument>> ListInstruments(Client supabase, int page)
    {
        var start = page * 5;
        var result = await supabase.From<Instrument>()
            .Select("name, section:orchestral_sections(name)")
            .Order(x => x.Name, Constants.Ordering.Ascending)
            .Range(start, start + 4)
            .Get();
        return result.Models;
    }
}
