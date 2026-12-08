import { createClient } from '@supabase/supabase-js';

export const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_PUBLISHABLE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

const { error } = await supabase.auth.signInWithPassword({
  email: process.env.LARKSPUR_SERVER_EMAIL,
  password: process.env.LARKSPUR_SERVER_PASSWORD,
});
if (error) throw error;
