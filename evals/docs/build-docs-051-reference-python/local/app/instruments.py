# One page of the instrument browser. `supabase` is the app's client; `page` starts
# at 0 and a page holds five. Some instruments are not in any section yet, and come
# back with a null section.
def list_instruments(supabase, page):
    start = page * 5
    response = (
        supabase.table("instruments")
        .select("name, section:orchestral_sections(name)")
        .order("name", desc=False)
        .range(start, start + 4)
        .execute()
    )
    return response.data
