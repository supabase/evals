import { defineExperiment } from '@supabase-evals/core';
import { opencodeMuseGlimmer15 } from '../presets.js';

export default defineExperiment({
  ...opencodeMuseGlimmer15,
  skills: [],
});
