import { defineExperiment } from '@supabase-evals/core';
import { localStackRuntime } from '@supabase-evals/sandbox';
import { codexGpt6Luna } from '../presets.js';

export default defineExperiment({
  ...codexGpt6Luna,
  localStack: localStackRuntime({
    cliRevision: 'b141db10928fcce1ae4651bb669ffd4fb330c941',
  }),
});
