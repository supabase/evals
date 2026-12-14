import { startResumeUpload } from './resumes.js';

export async function postResumeUpload(applicationId) {
  try {
    return Response.json(await startResumeUpload(applicationId));
  } catch {
    return new Response('Application not found', { status: 404 });
  }
}
