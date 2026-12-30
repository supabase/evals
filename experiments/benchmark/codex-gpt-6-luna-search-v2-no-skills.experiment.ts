import {
  defineExperiment,
  platformLiteRuntime,
  supabaseMcpServer,
} from '@supabase-evals/core';
import { localStackRuntime } from '@supabase-evals/sandbox';
import { codexGpt6LunaNoSkills } from '../presets.js';

const revision = '149ccaf39fbe913815eec051c4883af8d9a8f7c5';

export default defineExperiment({
  ...codexGpt6LunaNoSkills,
  runtime: platformLiteRuntime({
    mcpServers: [supabaseMcpServer({ revision })],
  }),
  localStack: localStackRuntime({ mcpRevision: revision }),
});
