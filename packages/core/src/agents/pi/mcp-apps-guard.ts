// Companion to pi-mcp-adapter. It ends the run before the first model request unless every required MCP
// server connected, and drops the headless "Open manually: <localhost URL>" note from UI tool results.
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

// Messages the adapter appends under MCP_UI_VIEWER=none (pi-mcp-adapter ui-session.ts).
const UI_NOTE_ACTIONS = [
  'MCP UI window was suppressed.',
  'Updated the suppressed MCP UI session.',
];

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

/** The content without the suppressed-UI note, or undefined when it has none. */
export function withoutUiNote<T extends { type: string; text?: string }>(
  content: T[],
  details: unknown
): T[] | undefined {
  const { uiViewer, uiUrl } = (details ?? {}) as {
    uiViewer?: unknown;
    uiUrl?: unknown;
  };
  if (uiViewer !== 'suppressed' || typeof uiUrl !== 'string') return;
  const notes = UI_NOTE_ACTIONS.map(
    (action) => `\n\n${action} Open manually: ${uiUrl}`
  );
  let changed = false;
  const next = content.flatMap((block) => {
    const note =
      block.type === 'text' && notes.find((n) => block.text?.endsWith(n));
    if (!note || !block.text) return [block];
    changed = true;
    const text = block.text.slice(0, -note.length);
    // An image-only result gets the note as its own text block.
    return text ? [{ ...block, text }] : [];
  });
  return changed ? next : undefined;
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

  pi.on('tool_result', (event) => {
    const content = withoutUiNote(event.content, event.details);
    // Replacing content drops structuredContent unless it is returned too.
    if (content) return { content, structuredContent: event.structuredContent };
  });
}
