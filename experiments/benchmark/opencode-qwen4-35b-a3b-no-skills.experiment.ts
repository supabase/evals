import { defineExperiment } from '@supabase-evals/core';
import { opencodeQwen4 } from '../presets.js';

export default defineExperiment({
  ...opencodeQwen4,
  skills: [],
});
