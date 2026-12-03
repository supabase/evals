import { defineExperiment } from '@supabase-evals/core';
import { localStackRuntime } from '@supabase-evals/sandbox';
import { codexGpt6Luna } from '../presets.js';

export default defineExperiment({
  ...codexGpt6Luna,
  localStack: localStackRuntime({
    cliRevision: '353e13a0255b471c693fea4b2d725fdef9a176e6',
  }),
});
