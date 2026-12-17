import { defineExperiment } from '@supabase-evals/core';
import { localStackRuntime } from '@supabase-evals/sandbox';
import { claudeCodeOpus55 } from '../presets.js';

export default defineExperiment({
  ...claudeCodeOpus55,
  localStack: localStackRuntime({ docker: 'absent', mcpServers: {} }),
  skipEval: ({ metadata }) =>
    metadata.interface !== 'cli' ||
    metadata.preinstallCli !== false ||
    metadata.needsDocker !== false ||
    metadata.startLocalStack === true ||
    metadata.hostedProject === true,
});
