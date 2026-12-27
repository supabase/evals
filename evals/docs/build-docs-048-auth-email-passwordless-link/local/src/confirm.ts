import type { EmailOtpType } from '@supabase/supabase-js';
import { supabase } from './supabase';

// The page at http://127.0.0.1:3000/auth/confirm, where the link in the sign-in
// email is meant to land. It is finished and belongs to the web team: it signs
// someone in from the `token_hash` and `type` in the address.
export async function confirm(url: URL) {
  const tokenHash = url.searchParams.get('token_hash');
  const type = url.searchParams.get('type') as EmailOtpType | null;
  if (!tokenHash || !type) {
    return { error: new Error('This link is missing something') };
  }
  return supabase.auth.verifyOtp({ token_hash: tokenHash, type });
}
