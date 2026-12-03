import {
  defineExperiment,
  platformLiteRuntime,
  supabaseMcpServer,
} from '@supabase-evals/core';
import { codexGpt6Luna } from '../presets.js';

// AI-1475 POC. Tools mode uses one host-side HTTP MCP server instead of stdio
// in the sandbox. Local-stack mode keeps stdio.
export default defineExperiment({
  ...codexGpt6Luna,
  runtime: platformLiteRuntime({
    mcpServers: [supabaseMcpServer({ transport: 'http' })],
  }),
});
