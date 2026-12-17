import { supabase } from './supabase';

// The sign-in screen. Anyone can join just by typing their email.
export async function sendLink(email: string) {
  return supabase.auth.signInWithOtp({ email });
}
