import {
  defineExperiment,
  platformLiteRuntime,
  supabaseMcpServer,
} from '@supabase-evals/core';
import { localStackRuntime } from '@supabase-evals/sandbox';
import { codexGpt6LunaNoSkills } from '../presets.js';

const revision = 'b4b454ab105d9260c6177158c7d39b86a98c4add';

export default defineExperiment({
  ...codexGpt6LunaNoSkills,
  runtime: platformLiteRuntime({
    mcpServers: [supabaseMcpServer({ revision })],
  }),
  localStack: localStackRuntime({ mcpRevision: revision }),
});
