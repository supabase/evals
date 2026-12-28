import { describe, expect, it } from 'vitest';
import type { McpStatusSnapshot } from 'pi-mcp-adapter/types';
import { notReadyServers } from './mcp-apps-guard.js';

const server = (name: string, status: string) =>
  ({ name, status }) as McpStatusSnapshot['servers'][number];

describe('notReadyServers', () => {
  it('lists every required server that is not connected', () => {
    const snapshot = {
      servers: [
        server('supabase-mcp', 'connected'),
        server('docs', 'failed'),
        server('remote', 'needs-auth'),
      ],
    };
    expect(
      notReadyServers(['supabase-mcp', 'docs', 'remote', 'gone'], snapshot, [])
    ).toEqual(['docs (failed)', 'remote (needs-auth)', 'gone (missing)']);
  });

  it('passes when every required server connected', () => {
    const snapshot = { servers: [server('supabase-mcp', 'connected')] };
    expect(notReadyServers(['supabase-mcp'], snapshot, ['read'])).toEqual([]);
  });

  it('fails closed without a status or with the proxy fallback', () => {
    expect(notReadyServers(['s'], undefined, [])).toEqual([
      'pi-mcp-adapter (no status)',
    ]);
    const snapshot = { servers: [server('s', 'connected')] };
    expect(notReadyServers(['s'], snapshot, ['mcp'])).toEqual([
      'mcp proxy (active)',
    ]);
  });
});
