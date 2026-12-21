import {
  defineExperiment,
  piAgent,
  piMcpAppsExtension,
  platformLiteRuntime,
  supabaseMcpServer,
} from '@supabase-evals/core';
import { isMcpAppsEval, SHOW_QUERY_EVAL_ID } from '../presets.js';

// supabase/mcp#697, which adds show_query. Over HTTP, apps turn on with `experimental_apps`.
const SHOW_QUERY_MCP_REVISION = '84a1a7797cfcb6c427d186e6e81ef6ff3c46aab9';

export default defineExperiment({
  agent: piAgent({
    model: 'openai/gpt-6-luna',
    reasoningEffort: 'medium',
    // MCP Apps tools are gated on the UI capability, which only 2026-07-28 carries per request.
    mcpProtocol: '2026-07-28',
    extensions: [piMcpAppsExtension],
  }),
  runtime: platformLiteRuntime({
    mcpServers: [
      supabaseMcpServer({
        revision: SHOW_QUERY_MCP_REVISION,
        experimentalApps: true,
      }),
    ],
  }),
  skills: ['supabase', 'supabase-postgres-best-practices'],
  // Pi only runs the MCP Apps scenarios for now. This build only has show_query.
  skipEval: (ev) => !isMcpAppsEval(ev) || ev.id !== SHOW_QUERY_EVAL_ID,
});
