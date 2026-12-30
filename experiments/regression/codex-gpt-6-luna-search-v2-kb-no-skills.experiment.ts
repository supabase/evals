import {
  defineExperiment,
  platformLiteRuntime,
  supabaseMcpServer,
} from '@supabase-evals/core';
import { localStackRuntime } from '@supabase-evals/sandbox';
import { codexGpt6LunaNoSkills } from '../presets.js';

const revision = '1038764d07150f581eba208788f0cc301740cae8';

export default defineExperiment({
  ...codexGpt6LunaNoSkills,
  runtime: platformLiteRuntime({
    mcpServers: [supabaseMcpServer({ revision })],
  }),
  localStack: localStackRuntime({ mcpRevision: revision }),
});
