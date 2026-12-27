import { supabase } from './supabase';

// The sign-up form. The two names travel with the sign-up, under these keys.
export async function signUp(
  email: string,
  password: string,
  firstName: string,
  lastName: string
) {
  return supabase.auth.signUp({
    email,
    password,
    options: { data: { first_name: firstName, last_name: lastName } },
  });
}
