import {
  defineExperiment,
  platformLiteRuntime,
  supabaseMcpServer,
} from '@supabase-evals/core';
import { localStackRuntime } from '@supabase-evals/sandbox';
import { codexGpt6LunaNoSkills } from '../presets.js';

const revision = '3967c6692308c56c753b542c6a9f4c894f03be34';

export default defineExperiment({
  ...codexGpt6LunaNoSkills,
  runtime: platformLiteRuntime({
    mcpServers: [supabaseMcpServer({ revision })],
  }),
  localStack: localStackRuntime({ mcpRevision: revision }),
});
