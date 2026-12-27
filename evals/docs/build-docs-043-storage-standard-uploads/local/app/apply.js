import { createClient } from '@supabase/supabase-js';
import { saveResume } from './resume.js';

const supabase = createClient(
  window.LARKSPUR.supabaseUrl,
  window.LARKSPUR.publishableKey
);

export async function onResumePicked(applicationId, file) {
  const response = await fetch(
    `/api/applications/${applicationId}/resume-upload`,
    { method: 'POST' }
  );
  if (!response.ok) throw new Error('Could not start the upload');
  await saveResume(supabase, await response.json(), file);
}
