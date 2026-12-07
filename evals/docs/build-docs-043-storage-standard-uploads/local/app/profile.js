import { RESUMES, resumeAddress, saveResume } from './resume.js';

export async function onResumePicked(supabase, file) {
  await saveResume(supabase, file);
  return showResume(supabase);
}

export async function showResume(supabase) {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const { data, error } = await supabase.storage
    .from(RESUMES)
    .download(resumeAddress(user.id));
  if (error) throw error;
  return URL.createObjectURL(data);
}
