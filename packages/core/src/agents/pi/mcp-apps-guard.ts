// Companion to pi-mcp-adapter. It ends the run before the first model request unless every required MCP
// server connected.
// Staged next to the adapter install, so `pi-mcp-adapter/types` resolves.
import { writeFileSync } from 'node:fs';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { MCP_STATUS_EVENT, type McpStatusSnapshot } from 'pi-mcp-adapter/types';

/** JSON array of the configured server names, set by the runner. */
export const REQUIRED_SERVERS_ENV = 'PI_MCP_REQUIRED_SERVERS';
/** Where the guard writes its `GuardStatus`, set by the runner. */
export const STATUS_FILE_ENV = 'PI_MCP_STATUS_FILE';

/** The runner scores an attempt only when this says `ready`. Stderr is shared with diagnostics. */
export interface GuardStatus {
  ready: boolean;
  notReady: string[];
}

/**
 * `name (status)` of each required server that is not connected, plus the
 * adapter's `mcp` proxy, which it registers when a server has no direct tools.
 */
export function notReadyServers(
  required: string[],
  snapshot: Pick<McpStatusSnapshot, 'servers'> | undefined,
  activeTools: string[]
): string[] {
  if (!snapshot) return ['pi-mcp-adapter (no status)'];
  const status = new Map(snapshot.servers.map((s) => [s.name, s.status]));
  const notReady = required
    .filter((name) => status.get(name) !== 'connected')
    .map((name) => `${name} (${status.get(name) ?? 'missing'})`);
  if (activeTools.includes('mcp')) notReady.push('mcp proxy (active)');
  return notReady;
}

export default function mcpAppsGuard(pi: ExtensionAPI): void {
  const required: string[] = JSON.parse(
    process.env[REQUIRED_SERVERS_ENV] ?? '[]'
  );
  let snapshot: McpStatusSnapshot | undefined;
  pi.events.on(MCP_STATUS_EVENT, (data) => {
    snapshot = data as McpStatusSnapshot;
  });

  // The adapter's `input` handler waits for initialization, which publishes the first snapshot.
  pi.on('before_agent_start', () => {
    const notReady = notReadyServers(required, snapshot, pi.getActiveTools());
    const status: GuardStatus = { ready: notReady.length === 0, notReady };
    writeFileSync(process.env[STATUS_FILE_ENV]!, JSON.stringify(status));
    if (status.ready) return;
    console.error(`MCP: required servers not ready: ${notReady.join(', ')}`);
    // Handler errors are logged and the run continues, so exit before the model is called.
    process.exit(1);
  });
}
