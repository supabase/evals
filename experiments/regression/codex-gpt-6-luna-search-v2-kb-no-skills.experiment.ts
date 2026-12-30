import {
  defineExperiment,
  platformLiteRuntime,
  supabaseMcpServer,
} from '@supabase-evals/core';
import { localStackRuntime } from '@supabase-evals/sandbox';
import { codexGpt6LunaNoSkills } from '../presets.js';

const revision = '813c9a0a247867f220c49192b46e8260b8cb6486';

export default defineExperiment({
  ...codexGpt6LunaNoSkills,
  runtime: platformLiteRuntime({
    mcpServers: [supabaseMcpServer({ revision })],
  }),
  localStack: localStackRuntime({ mcpRevision: revision }),
});
