// Replaces Pi's built-in MCP (`--no-mcp -e`) with an MCP Apps client that hides app-only tools and keeps `_meta` in details.
// Staged verbatim into the sandbox, so it imports only Pi's packages and node builtins.
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  type ExtensionAPI,
  getAgentDir,
  type ToolDefinition,
  VERSION,
} from '@earendil-works/pi-coding-agent';
import {
  type CallToolResult,
  createMcpToolName,
  limitMcpContent,
  McpClient,
  McpInitializeRejectedError,
  type McpHttpServerConfig,
  type McpStdioServerConfig,
  McpTimeoutError,
  normalizeMcpInputSchema,
  STATELESS_PROTOCOL_VERSION,
  StdioTransport,
  StreamableHttpTransport,
  type Tool,
  toMcpModelContent,
  validateMcpServerConfig,
} from '@earendil-works/pi-mcp';

export const MCP_APPS_CAPABILITIES = {
  extensions: {
    'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
  },
};

export interface McpAppsToolDetails {
  server: string;
  tool: string;
  mcpResult: CallToolResult;
}

const DEFAULT_TIMEOUT_SECONDS = 60;

// Like Pi's output files: private, never following a pre-placed link.
async function saveOutput(
  data: string | Uint8Array,
  extension: string
): Promise<string> {
  const path = join(
    tmpdir(),
    `pi-mcp-${randomBytes(8).toString('hex')}${extension}`
  );
  await writeFile(path, data, { mode: 0o600, flag: 'wx' });
  return path;
}

// MCP Apps app-only tools list a `visibility` without 'model'.
function isModelVisible(tool: Tool): boolean {
  const ui = tool._meta?.ui;
  const visibility =
    ui && typeof ui === 'object' && 'visibility' in ui
      ? ui.visibility
      : undefined;
  return !Array.isArray(visibility) || visibility.includes('model');
}

/** Registers the model-visible tools of one connected client under Pi's `mcp__<server>__<tool>` names. */
export async function registerAppTools(
  pi: ExtensionAPI,
  server: string,
  client: McpClient,
  taken: Set<string> = new Set()
): Promise<string[]> {
  const tools = client.serverCapabilities?.tools
    ? await client.listTools()
    : [];
  const registered: string[] = [];
  for (const tool of tools.filter(isModelVisible)) {
    const name = createMcpToolName(server, tool.name, (candidate) =>
      taken.has(candidate)
    );
    taken.add(name);
    registered.push(name);
    const definition: ToolDefinition = {
      name,
      label: `${server}/${tool.name}`,
      description:
        tool.description?.trim() ||
        tool.title ||
        tool.annotations?.title ||
        `MCP tool ${tool.name} from server ${server}`,
      parameters: normalizeMcpInputSchema(
        tool.inputSchema
      ) as ToolDefinition['parameters'],
      async execute(_toolCallId, params, signal) {
        const mcpResult = await client.callTool(
          tool.name,
          (params ?? {}) as Record<string, unknown>,
          {
            signal,
          }
        );
        // Same model content as Pi's built-in `convertMcpResult`; `_meta` never reaches the model.
        const converted = await toMcpModelContent(server, mcpResult, {
          saveOutput,
        });
        if (
          mcpResult.isError &&
          !converted.some((block) => block.type === 'text' && block.text)
        ) {
          converted.push({
            type: 'text',
            text: `MCP tool ${server}/${tool.name} returned an error`,
          });
        }
        const { content } = await limitMcpContent(converted, saveOutput);
        const details: McpAppsToolDetails = {
          server,
          tool: tool.name,
          mcpResult,
        };
        return {
          content,
          details,
          ...(mcpResult.isError ? { isError: true } : {}),
        };
      },
    };
    pi.registerTool(definition);
  }
  return registered;
}

export type McpServerEntry = { name: string } & (
  | { kind: 'stdio'; config: McpStdioServerConfig }
  | { kind: 'http'; config: McpHttpServerConfig }
);

/** Enabled stdio and streamable HTTP servers of an `mcp.json` document; a `url` selects HTTP. */
export function parseMcpServers(parsed: unknown): McpServerEntry[] {
  const servers =
    parsed &&
    typeof parsed === 'object' &&
    'mcpServers' in parsed &&
    parsed.mcpServers &&
    typeof parsed.mcpServers === 'object'
      ? parsed.mcpServers
      : {};
  return Object.entries(servers).flatMap(([name, raw]): McpServerEntry[] => {
    const result = validateMcpServerConfig(name, raw);
    if (result.kind === 'invalid' || result.config.enabled === false) return [];
    return [
      result.kind === 'stdio'
        ? { name, kind: 'stdio', config: result.config }
        : { name, kind: 'http', config: result.config },
    ];
  });
}

export function createTransport(
  entry: McpServerEntry,
  cwd: string
): StdioTransport | StreamableHttpTransport {
  if (entry.kind === 'http') {
    return new StreamableHttpTransport({
      url: entry.config.url,
      headers: entry.config.headers,
    });
  }
  // StdioTransport merges `env` over process.env.
  return new StdioTransport({
    command: entry.config.command,
    args: entry.config.args,
    cwd: resolve(cwd, entry.config.cwd ?? '.'),
    env: entry.config.env,
    stderr: 'pipe',
  });
}

async function connect(
  entry: McpServerEntry,
  cwd: string,
  protocol = entry.config.protocol ?? 'auto'
): Promise<McpClient> {
  const client = new McpClient({
    name: 'pi',
    version: VERSION,
    protocol,
    capabilities: MCP_APPS_CAPABILITIES,
    requestTimeoutMs: (entry.config.timeout ?? DEFAULT_TIMEOUT_SECONDS) * 1000,
    roots: [{ uri: pathToFileURL(cwd).href, name: basename(cwd) }],
  });
  const transport = createTransport(entry, cwd);
  try {
    await client.connect(transport);
    return client;
  } catch (error) {
    await client.close().catch(() => undefined);
    // Like Pi's built-in: a stdio server that rejects `initialize` is started once more on the stateless revision.
    const restart =
      entry.kind === 'stdio' &&
      entry.config.protocol === undefined &&
      protocol === 'auto' &&
      error instanceof McpInitializeRejectedError &&
      !(error.discoverError instanceof McpTimeoutError);
    if (restart) return connect(entry, cwd, STATELESS_PROTOCOL_VERSION);
    const stderr =
      transport instanceof StdioTransport ? transport.stderr.trim() : '';
    throw new Error(
      `MCP server "${entry.name}" failed to connect: ${String(error)}${stderr ? `\n${stderr}` : ''}`
    );
  }
}

async function readMcpServers(): Promise<McpServerEntry[]> {
  let raw: string;
  try {
    raw = await readFile(join(getAgentDir(), 'mcp.json'), 'utf8');
  } catch {
    return [];
  }
  return parseMcpServers(JSON.parse(raw));
}

export default function mcpAppsExtension(pi: ExtensionAPI): void {
  const clients: McpClient[] = [];

  // Awaited by Pi before the first prompt, so tools are registered before the first model call in `-p` mode.
  pi.on('session_start', async (_event, ctx) => {
    const taken = new Set<string>();
    const results = await Promise.allSettled(
      (await readMcpServers()).map(async (entry) => {
        const client = await connect(entry, ctx.cwd);
        clients.push(client);
        await registerAppTools(pi, entry.name, client, taken);
      })
    );
    const failures = results.flatMap((result) =>
      result.status === 'rejected' ? [String(result.reason)] : []
    );
    if (failures.length > 0) throw new Error(failures.join('\n'));
  });

  pi.on('session_shutdown', async () => {
    await Promise.all(
      clients.splice(0).map((client) => client.close().catch(() => undefined))
    );
  });
}
