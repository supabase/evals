import {
  defineExperiment,
  platformLiteRuntime,
  supabaseMcpServer,
} from '@supabase-evals/core';
import { codexGpt6Luna } from '../presets.js';

// Preview of the 0.22.0 release PR supabase/mcp#656. Switch to 0.22.0 once it is on npm.
const MCP_HTTP_PREVIEW =
  'https://pkg.pr.new/@supabase/mcp-server-supabase@e8932c0';

// AI-1475 POC. Tools mode uses one host-side HTTP MCP server instead of stdio
// in the sandbox. Local-stack mode keeps stdio.
export default defineExperiment({
  ...codexGpt6Luna,
  runtime: platformLiteRuntime({
    mcpServers: [
      supabaseMcpServer({ transport: 'http', version: MCP_HTTP_PREVIEW }),
    ],
  }),
});
