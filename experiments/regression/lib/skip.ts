import type { EvalMetadata } from '@supabase-evals/core';

/** MCP Apps evals need a client that advertises the MCP Apps UI capability, so only the Pi experiment runs them. */
export function isMcpAppsEval(ev: { metadata: EvalMetadata }): boolean {
  return ev.metadata.customMetadata?.mcpApps === true;
}
