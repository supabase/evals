import { defineExperiment } from '@supabase-evals/core';
import { codexGpt6Luna } from '../presets.js';

export default defineExperiment({
  ...codexGpt6Luna,
  skipEval: (ev) => ev.id === 'build-project-001-confirm-cost-once',
});
