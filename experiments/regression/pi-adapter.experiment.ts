import {
  defineExperiment,
  piAgent,
  platformLiteRuntime,
  supabaseMcpServer,
} from '@supabase-evals/core';
const isMcpAppsEval = (ev: {metadata: {customMetadata?: Record<string, unknown>}}) => ev.metadata.customMetadata?.mcpApps === true;

// supabase/mcp#673 preview (show_issues description). Over HTTP, apps turn on with `experimental_apps`.
const SHOW_ISSUES_MCP_VERSION =
  'https://pkg.pr.new/@supabase/mcp-server-supabase@12ca1f4';

export default defineExperiment({
  agent: piAgent({
    model: 'openai/gpt-6-luna',
    reasoningEffort: 'medium',
    // show_issues is gated on the UI capability, which only 2026-07-28 carries per request.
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
