import {
  defineExperiment,
  piAgent,
  platformLiteRuntime,
  supabaseMcpServer,
} from '@supabase-evals/core';
import { isMcpAppsEval } from './lib/skip.js';

// First release with supabase/mcp#673 (show_issues description).
const SHOW_ISSUES_MCP_VERSION = '0.23.0';

export default defineExperiment({
  agent: piAgent({
    model: 'openai/gpt-6-luna',
    reasoningEffort: 'medium',
    // show_issues is gated on the UI capability, which only 2026-07-28 carries per request.
    mcpProtocol: '2026-07-28',
    mcpApps: true,
  }),
  runtime: platformLiteRuntime({
    mcpServers: [
      supabaseMcpServer({
        version: SHOW_ISSUES_MCP_VERSION,
        experimentalApps: true,
      }),
    ],
  }),
  skills: ['supabase', 'supabase-postgres-best-practices'],
  // Pi only runs the MCP Apps scenarios for now.
  skipEval: (ev) => !isMcpAppsEval(ev),
});
