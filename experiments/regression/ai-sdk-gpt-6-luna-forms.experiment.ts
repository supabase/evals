import { openai } from '@ai-sdk/openai';
import {
  aiSdkAgent,
  defineExperiment,
  platformLiteRuntime,
  supabaseMcpServer,
} from '@supabase-evals/core';
import { projectConfirmationTools } from '../../apps/framework/lib/project-confirmation.js';

export default defineExperiment({
  agent: aiSdkAgent({
    model: openai('gpt-6-luna'),
    createMcpTools: projectConfirmationTools,
  }),
  runtime: platformLiteRuntime({
    organizationPlan: 'pro',
    mcpServers: [
      supabaseMcpServer({ features: ['account'], skipElicitations: [] }),
    ],
  }),
  skills: [],
  skipEval: (ev) => ev.id !== 'build-project-001-confirm-cost-once',
});
