import { supabase } from './supabase.js';
import { signOutEverywhere, signOutHere } from './session.js';

document.querySelector('#sign-out').addEventListener('click', async () => {
  await signOutHere(supabase);
  window.location.assign('/signed-out');
});

document
  .querySelector('#sign-out-everywhere')
  .addEventListener('click', async () => {
    await signOutEverywhere(supabase);
    window.location.assign('/signed-out');
  });
