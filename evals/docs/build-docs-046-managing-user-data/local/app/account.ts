import { supabase } from './supabase';

// The line at the top of the account page. It reads the signed-in person's own
// row from `profiles`, which is what carries their name.
export async function welcome(userId: string): Promise<string> {
  const { data, error } = await supabase
    .from('profiles')
    .select('first_name, last_name')
    .eq('id', userId)
    .single();
  if (error) throw error;
  const name = [data.first_name, data.last_name].filter(Boolean).join(' ');
  return name ? `Welcome, ${name}` : 'Welcome';
}
