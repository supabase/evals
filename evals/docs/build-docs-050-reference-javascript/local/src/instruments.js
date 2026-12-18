// One page of the instrument browser. `supabase` is the app's client; `page` starts at 0
// and a page holds five. Some instruments are not in any section yet, and come back
// with a null section.
export async function listInstruments(supabase, page) {
  const from = page * 5;
  const { data, error } = await supabase
    .from('instruments')
    .select('name, section:orchestral_sections(name)')
    .order('name', { ascending: true })
    .range(from, from + 4);
  if (error) throw error;
  return data;
}
