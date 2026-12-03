import {
  defineExperiment,
  platformLiteRuntime,
  supabaseMcpServer,
} from '@supabase-evals/core';
import { codexGpt6Luna } from '../presets.js';

// Preview of supabase/mcp#680, which adds the --http startup flags. Use the release once it ships.
const MCP_HTTP_PREVIEW =
  'https://pkg.pr.new/@supabase/mcp-server-supabase@ce80122';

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
