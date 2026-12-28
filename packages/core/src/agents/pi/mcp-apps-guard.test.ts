import { describe, expect, it } from 'vitest';
import type { McpStatusSnapshot } from 'pi-mcp-adapter/types';
import { notReadyServers, withoutUiNote } from './mcp-apps-guard.js';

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

describe('withoutUiNote', () => {
  const url = 'http://localhost:39213/?session=abc';
  const suppressed = { uiViewer: 'suppressed', uiUrl: url };

  it.each([
    'MCP UI window was suppressed.',
    'Updated the suppressed MCP UI session.',
  ])('drops the note after: %s', (action) => {
    const image = { type: 'image', data: 'x' };
    expect(
      withoutUiNote(
        [
          {
            type: 'text',
            text: `1 issue found.\n\n${action} Open manually: ${url}`,
          },
          image,
        ],
        suppressed
      )
    ).toEqual([{ type: 'text', text: '1 issue found.' }, image]);
  });

  it('drops the note block of an image-only result', () => {
    const image = { type: 'image', data: 'x' };
    expect(
      withoutUiNote(
        [
          image,
          {
            type: 'text',
            text: `\n\nMCP UI window was suppressed. Open manually: ${url}`,
          },
        ],
        suppressed
      )
    ).toEqual([image]);
  });

  it('leaves other results untouched', () => {
    const text = `see\n\nMCP UI window was suppressed. Open manually: ${url}`;
    // Not a suppressed-UI result, e.g. a `read` of a file containing the note.
    expect(withoutUiNote([{ type: 'text', text }], undefined)).toBeUndefined();
    // A different URL than the one the adapter reported.
    expect(
      withoutUiNote([{ type: 'text', text }], {
        ...suppressed,
        uiUrl: 'http://localhost:1/',
      })
    ).toBeUndefined();
  });
});
