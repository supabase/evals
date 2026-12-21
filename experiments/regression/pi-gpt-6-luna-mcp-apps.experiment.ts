import {
  defineExperiment,
  piAgent,
  piMcpAppsExtension,
  platformLiteRuntime,
  supabaseMcpServer,
} from '@supabase-evals/core';
import { isMcpAppsEval, SHOW_QUERY_EVAL_ID } from '../presets.js';

// supabase/mcp#673 preview (show_issues description). Over HTTP, apps turn on with `experimental_apps`.
const SHOW_ISSUES_MCP_VERSION =
  'https://pkg.pr.new/@supabase/mcp-server-supabase@ba1eac2';

export default defineExperiment({
  agent: piAgent({
    model: 'openai/gpt-6-luna',
    reasoningEffort: 'medium',
    // show_issues is gated on the UI capability, which only 2026-07-28 carries per request.
    mcpProtocol: '2026-07-28',
    extensions: [piMcpAppsExtension],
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
  // Pi only runs the MCP Apps scenarios for now. This build has no show_query.
  skipEval: (ev) => !isMcpAppsEval(ev) || ev.id === SHOW_QUERY_EVAL_ID,
});
