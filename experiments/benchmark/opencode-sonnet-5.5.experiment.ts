import { defineExperiment } from '@supabase-evals/core';
import { opencodeSonnet55 } from '../presets.js';

export default defineExperiment({
  ...opencodeSonnet55,
});
