import { defineExperiment } from '@supabase-evals/core';
import { codexGpt6LunaNoSkills } from '../presets.js';
import { isMcpAppsEval } from './lib/skip.js';

export default defineExperiment({
  ...codexGpt6LunaNoSkills,
  skipEval: (ev) => codexGpt6LunaNoSkills.skipEval(ev) || isMcpAppsEval(ev),
});
