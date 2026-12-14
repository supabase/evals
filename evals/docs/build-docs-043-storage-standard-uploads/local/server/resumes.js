import { supabase } from './supabase.js';

export const RESUMES = 'resumes';

export function resumeAddress(applicationId) {
  return `${applicationId}/resume.pdf`;
}

export async function startResumeUpload(applicationId) {
  throw new Error('startResumeUpload is not set up yet');
}
