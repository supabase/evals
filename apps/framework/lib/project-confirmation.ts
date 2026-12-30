import { createMCPClient } from '@ai-sdk/mcp';
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import type { ToolSet } from 'ai';
import type { McpServerConfig } from '@supabase-evals/core';

export async function projectConfirmationTools(
  servers: Record<string, McpServerConfig>
) {
  const transport = servers['supabase-mcp'];
  if (transport?.type !== 'http')
    throw new Error('Expected Supabase MCP over HTTP');

  // The connector lists legacy cost tools but can show a form at creation time.
  const catalog = await createMCPClient({ transport });
  const runtime = new Client(
    { name: 'eval', version: '1' },
    {
      capabilities: { elicitation: { form: {} } },
      versionNegotiation: { mode: 'auto' },
    }
  );
  const close = async () => {
    await Promise.all([catalog.close(), runtime.close()]);
  };
  try {
    const elicitations: string[] = [];
    runtime.setRequestHandler('elicitation/create', async ({ params }) => {
      if (params.mode === 'url') throw new Error('Expected a cost form');
      elicitations.push(params.message);
      return { action: 'accept', content: {} };
    });
    await runtime.connect(
      new StreamableHTTPClientTransport(new URL(transport.url), {
        requestInit: { headers: transport.headers },
      })
    );
    // Stateless HTTP needs modern MCP to carry form support on tools/call.
    if (runtime.getProtocolEra() !== 'modern') {
      throw new Error('Project confirmation requires modern MCP negotiation');
    }
    const tools: ToolSet = await catalog.tools();
    for (const tool of Object.values(tools)) tool.strict = false;
    tools.create_project.execute = async (input) =>
      runtime.callTool({ name: 'create_project', arguments: input });
    return [{ serverName: 'supabase-mcp', tools, elicitations, close }];
  } catch (error) {
    await close();
    throw error;
  }
}
