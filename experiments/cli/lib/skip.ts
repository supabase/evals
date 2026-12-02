import { isStagingConfigured, type EvalMetadata } from '@supabase-evals/core';

/** Runs only evals that exercise the real CLI, skipping platform-lite-linked ones and staging ones when staging is unconfigured. */
export function skipUnlessCli(ev: {
  id: string;
  metadata: EvalMetadata;
}): boolean {
  if (ev.metadata.interface !== 'cli') return true;
  if (ev.metadata.hostedProject === true) return true;
  return ev.metadata.hostedProject === 'staging' && !isStagingConfigured();
}

/** A Docker-less sandbox can only run evals that declare they need no Docker and don't expect a pre-started stack; staging evals qualify when staging is configured. */
export function skipUnlessDockerless(ev: {
  id: string;
  metadata: EvalMetadata;
}): boolean {
  return (
    skipUnlessCli(ev) ||
    ev.metadata.needsDocker !== false ||
    ev.metadata.projectRunning !== false
  );
}
