export const RESUMES = 'resumes';

export function resumeAddress(candidateId) {
  return `${candidateId}/resume.pdf`;
}

export async function saveResume(supabase, file) {
  throw new Error('saveResume is not set up yet');
}
