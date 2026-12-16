import { defineExperiment } from '@supabase-evals/core';
import { opencodeQwen4Low } from '../presets.js';

export default defineExperiment({
  ...opencodeQwen4Low,
});
