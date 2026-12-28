import { describe, expect, it } from 'vitest';
import type { McpStatusSnapshot } from 'pi-mcp-adapter/types';
import { notReadyServers, withoutUiNote } from './mcp-apps-guard.js';

const server = (name: string, status: string) =>
  ({ name, status }) as McpStatusSnapshot['servers'][number];

describe('notReadyServers', () => {
  it('lists every server that is not connected', () => {
    const snapshot = {
      servers: [
        server('supabase-mcp', 'connected'),
        server('docs', 'failed'),
        server('remote', 'needs-auth'),
      ],
    };
    expect(notReadyServers(snapshot)).toEqual([
      'docs (failed)',
      'remote (needs-auth)',
    ]);
  });

  it('fails closed when the adapter never published a status', () => {
    expect(notReadyServers(undefined)).toEqual(['pi-mcp-adapter (no status)']);
  });
});

describe('withoutUiNote', () => {
  it.each([
    'MCP UI window was suppressed. Open manually: http://localhost:39213/?session=abc',
    'Updated the suppressed MCP UI session. Open manually: http://127.0.0.1:4100/s/1',
  ])('drops the headless note: %s', (note) => {
    const image = { type: 'image', data: 'x' };
    expect(
      withoutUiNote([
        { type: 'text', text: `1 issue found.\n\n${note}` },
        image,
      ])
    ).toEqual([{ type: 'text', text: '1 issue found.' }, image]);
  });

  it('leaves results without the note untouched', () => {
    expect(
      withoutUiNote([{ type: 'text', text: 'Open manually: see the docs' }])
    ).toBeUndefined();
  });
});
