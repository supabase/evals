import { defineExperiment } from '@supabase-evals/core';
import { codexGpt6Luna } from '../presets.js';
import { isMcpAppsEval } from './lib/skip.js';

export default defineExperiment({
  ...codexGpt6Luna,
  skipEval: isMcpAppsEval,
});
