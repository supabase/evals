// Companion to pi-mcp-adapter. It ends the run before the first model request unless every MCP server
// connected, and drops the headless "Open manually: <localhost URL>" note from UI tool results.
// Staged next to the adapter install, so `pi-mcp-adapter/types` resolves.
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { MCP_STATUS_EVENT, type McpStatusSnapshot } from 'pi-mcp-adapter/types';

export const MCP_NOT_READY = 'MCP: required servers not ready:';

// Appended to UI tool results under MCP_UI_VIEWER=none (pi-mcp-adapter ui-session.ts).
const UI_NOTE =
  /\n\n(?:MCP UI window was suppressed|Updated the suppressed MCP UI session)\. Open manually: \S+$/;

/** `name (status)` of each server that is not connected. No snapshot means the adapter never initialized. */
export function notReadyServers(
  snapshot: Pick<McpStatusSnapshot, 'servers'> | undefined
): string[] {
  if (!snapshot) return ['pi-mcp-adapter (no status)'];
  return snapshot.servers
    .filter((server) => server.status !== 'connected')
    .map((server) => `${server.name} (${server.status})`);
}

/** The content without the UI note, or undefined when it has none. */
export function withoutUiNote<T extends { type: string; text?: string }>(
  content: T[]
): T[] | undefined {
  let changed = false;
  const next = content.map((block) => {
    if (block.type !== 'text' || !block.text) return block;
    const text = block.text.replace(UI_NOTE, '');
    if (text === block.text) return block;
    changed = true;
    return { ...block, text };
  });
  return changed ? next : undefined;
}

export default function mcpAppsGuard(pi: ExtensionAPI): void {
  let snapshot: McpStatusSnapshot | undefined;
  pi.events.on(MCP_STATUS_EVENT, (data) => {
    snapshot = data as McpStatusSnapshot;
  });

  // The adapter's `input` handler waits for initialization, which publishes the first snapshot.
  pi.on('before_agent_start', () => {
    const notReady = notReadyServers(snapshot);
    if (notReady.length === 0) return;
    console.error(`${MCP_NOT_READY} ${notReady.join(', ')}`);
    // Handler errors are logged and the run continues, so exit before the model is called.
    process.exit(1);
  });

  pi.on('tool_result', (event) => {
    const content = withoutUiNote(event.content);
    // Replacing content drops structuredContent unless it is returned too.
    if (content) return { content, structuredContent: event.structuredContent };
  });
}
