import type {
  ExtensionAPI,
  ExtensionToolContext,
  ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import {
  type JsonRpcMessage,
  McpClient,
  StdioTransport,
  StreamableHttpTransport,
} from '@earendil-works/pi-mcp';
import { createInMemoryTransportPair } from '@earendil-works/pi-mcp/testing';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createTransport,
  MCP_APPS_CAPABILITIES,
  parseMcpServers,
  registerAppTools,
} from './mcp-apps-extension.js';

const UI = 'ui://issues/view.html';
const TOOLS = [
  {
    name: 'show_issues',
    inputSchema: { type: 'object' },
    _meta: { ui: { resourceUri: UI } },
  },
  {
    name: 'page_issues',
    inputSchema: { type: 'object' },
    _meta: { ui: { resourceUri: UI, visibility: ['app'] } },
  },
  {
    name: 'list_tables',
    description: 'List tables',
    inputSchema: { type: 'object' },
  },
];

async function connectScriptedServer() {
  const { client: clientSide, server } = createInMemoryTransportPair();
  let clientCapabilities: unknown;
  server.onMessage((message: JsonRpcMessage) => {
    if (!('id' in message) || !('method' in message)) return;
    const params = (message.params ?? {}) as Record<string, unknown>;
    const reply = (result: unknown) =>
      void server.send({
        jsonrpc: '2.0',
        id: message.id,
        result,
      } as JsonRpcMessage);
    if (message.method === 'initialize') {
      clientCapabilities = params.capabilities;
      reply({
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'stub', version: '1' },
      });
    } else if (message.method === 'tools/list') {
      reply({ tools: TOOLS });
    } else if (message.method === 'tools/call') {
      reply({
        content: [{ type: 'text', text: `called ${String(params.name)}` }],
        _meta: { 'supabase.com/view': { marker: 'UI_ONLY_MARKER' } },
        ...(params.name === 'list_tables' ? { isError: true } : {}),
      });
    }
  });
  await server.start();
  const client = new McpClient({
    name: 'pi',
    version: 'test',
    capabilities: MCP_APPS_CAPABILITIES,
  });
  await client.connect(clientSide);
  return { client, clientCapabilities: () => clientCapabilities };
}

function fakePi() {
  const tools = new Map<string, ToolDefinition>();
  const api = {
    registerTool: (tool: ToolDefinition) => tools.set(tool.name, tool),
    on: () => () => {},
  };
  // Only `registerTool` is used by registerAppTools.
  const pi = api as unknown as ExtensionAPI;
  return { pi, tools };
}

// The tools never read the context.
const ctx = undefined as unknown as ExtensionToolContext;

describe('registerAppTools', () => {
  let client: McpClient | undefined;
  afterEach(() => client?.close());

  it('advertises the MCP Apps UI capability', async () => {
    const connected = await connectScriptedServer();
    client = connected.client;
    expect(connected.clientCapabilities()).toMatchObject({
      extensions: {
        'io.modelcontextprotocol/ui': {
          mimeTypes: ['text/html;profile=mcp-app'],
        },
      },
    });
  });

  it('hides app-only tools and names the rest like built-in Pi', async () => {
    const connected = await connectScriptedServer();
    client = connected.client;
    const { pi, tools } = fakePi();
    await registerAppTools(pi, 'supabase-mcp', client);
    expect([...tools.keys()]).toEqual([
      'mcp__supabase_mcp__show_issues',
      'mcp__supabase_mcp__list_tables',
    ]);
  });

  it('keeps _meta in details.mcpResult but out of model content', async () => {
    const connected = await connectScriptedServer();
    client = connected.client;
    const { pi, tools } = fakePi();
    await registerAppTools(pi, 'supabase-mcp', client);
    const result = await tools
      .get('mcp__supabase_mcp__show_issues')
      ?.execute('call-1', {}, undefined, undefined, ctx);
    expect(result?.content).toEqual([
      { type: 'text', text: 'called show_issues' },
    ]);
    expect(result?.isError).toBeUndefined();
    expect(result?.details).toMatchObject({
      server: 'supabase-mcp',
      tool: 'show_issues',
      mcpResult: {
        _meta: { 'supabase.com/view': { marker: 'UI_ONLY_MARKER' } },
      },
    });
  });

  it('propagates isError', async () => {
    const connected = await connectScriptedServer();
    client = connected.client;
    const { pi, tools } = fakePi();
    await registerAppTools(pi, 'supabase-mcp', client);
    const result = await tools
      .get('mcp__supabase_mcp__list_tables')
      ?.execute('call-2', {}, undefined, undefined, ctx);
    expect(result?.isError).toBe(true);
    expect(result?.content).toEqual([
      { type: 'text', text: 'called list_tables' },
    ]);
  });
});

describe('parseMcpServers', () => {
  it('picks streamable HTTP for url entries and stdio for command entries', () => {
    const entries = parseMcpServers({
      mcpServers: {
        local: { command: 'node', args: ['server.mjs'] },
        remote: {
          url: 'https://mcp.example.com/mcp',
          headers: { Authorization: 'Bearer token' },
          exposure: 'direct',
          protocol: 'auto',
        },
        typed: {
          type: 'streamable-http',
          url: 'https://other.example.com/mcp',
        },
        disabled: { command: 'node', enabled: false },
        invalid: { args: ['no-command'] },
      },
    });
    expect(entries.map(({ name, kind }) => [name, kind])).toEqual([
      ['local', 'stdio'],
      ['remote', 'http'],
      ['typed', 'http'],
    ]);
    const remote = createTransport(entries[1], '/work');
    expect(remote).toBeInstanceOf(StreamableHttpTransport);
    expect(remote.options).toMatchObject({
      url: 'https://mcp.example.com/mcp',
      headers: { Authorization: 'Bearer token' },
    });
    expect(createTransport(entries[0], '/work')).toBeInstanceOf(StdioTransport);
  });
});
