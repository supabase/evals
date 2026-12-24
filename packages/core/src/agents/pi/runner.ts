import type { McpServerConfig as PiServer } from '@earendil-works/pi-coding-agent';
import type {
  McpConfig as AdapterConfig,
  ServerEntry,
} from 'pi-mcp-adapter/types';
import type { McpServerConfig } from '../../index.js';
import type { AgentRunner } from '../types.js';
import {
  npmGlobalBin,
  npmInstallGlobal,
  processStopReason,
  SCRATCH,
  shellQuote,
  writeSandboxFile,
} from '../shared.js';

const agentDir = '"$HOME/.pi/agent"';
const adapter = `${SCRATCH}/pi-adapter`;

function credentials(
  model: string
): Pick<AgentRunner, 'modelProvider' | 'apiKeyEnvVar'> {
  const [provider, id] = model.split('/');
  if (id && provider === 'openai')
    return { modelProvider: provider, apiKeyEnvVar: 'OPENAI_API_KEY' };
  if (id && provider === 'anthropic')
    return { modelProvider: provider, apiKeyEnvVar: 'ANTHROPIC_API_KEY' };
  throw new Error(`Expected openai/model or anthropic/model, got ${model}`);
}

function mcpConfig(servers: Record<string, McpServerConfig>, apps: boolean) {
  const mcpServers = Object.fromEntries(
    Object.entries(servers).map(([name, { type, ...server }]) => [
      name,
      apps
        ? ({
            ...server,
            directTools: true,
            protocolVersion: '2026-07-28',
          } satisfies ServerEntry)
        : ({ ...server, exposure: 'direct' } satisfies PiServer),
    ])
  );
  if (!apps) return { mcpServers };
  return {
    mcpServers,
    settings: {
      toolPrefix: 'mcp',
      // Retain the raw MCP result for scorers that inspect app metadata.
      directToolResultDetails: 'bounded',
      namespaceProxyTools: false,
      disableProxyTool: true,
    },
  } satisfies AdapterConfig;
}

export function createPiRunner(model: string, apps: boolean): AgentRunner {
  const { modelProvider, apiKeyEnvVar } = credentials(model);
  return {
    id: 'pi',
    displayName: 'Pi',
    defaultModel: model,
    modelProvider,
    apiKeyEnvVar,
    cliPackage: '@earendil-works/pi-coding-agent',
    defaultCliVersion: '1.8.0',
    sessionDir: `${agentDir}/sessions`,
    async install(sandbox, version) {
      await npmInstallGlobal(
        sandbox,
        `${this.cliPackage}@${shellQuote(version)}`,
        'Pi'
      );
      if (!apps) return;
      const install = await sandbox.exec(
        `npm install --ignore-scripts --prefix ${adapter} pi-mcp-adapter@7.0.1`,
        { timeoutMs: 300_000 }
      );
      if (!install.ok)
        throw new Error(`Pi adapter install failed: ${install.stderr}`);
    },
    async exec({
      sandbox,
      apiKey,
      userPromptPath,
      mcpServers,
      reasoningEffort,
      timeoutSec,
    }) {
      const file = apps ? 'mcp-adapter.json' : 'mcp.json';
      await sandbox.exec(`mkdir -p ${agentDir}`);
      await writeSandboxFile(
        sandbox,
        `${agentDir}/${file}`,
        JSON.stringify(mcpConfig(mcpServers, apps))
      );
      if (!apps && Object.keys(mcpServers).length) {
        // Native Pi can continue without a configured server and emit no warning.
        const check = await sandbox.exec(`${npmGlobalBin('pi')} mcp list`, {
          timeoutMs: 30_000,
        });
        if (!check.ok)
          throw new Error('Pi could not connect to the configured MCP servers');
      }
      const flags = [
        npmGlobalBin('pi'),
        '--mode json',
        '--approve',
        '--model',
        shellQuote(model),
      ];
      if (reasoningEffort)
        flags.push('--thinking', shellQuote(reasoningEffort));
      if (apps)
        flags.push(
          '--no-mcp',
          '-e',
          `${adapter}/node_modules/pi-mcp-adapter/index.ts`
        );
      const command = await sandbox.exec(
        `${flags.join(' ')} -p "$(cat ${userPromptPath})" < /dev/null`,
        {
          timeoutMs: timeoutSec * 1000,
          env: {
            [apiKeyEnvVar]: apiKey,
            PI_SKIP_VERSION_CHECK: '1',
            MCP_UI_VIEWER: 'none',
          },
        }
      );
      // Pi can report a broken server or extension and still exit successfully.
      if (
        /^(MCP: Failed to connect to |Extension error |Failed to load extension)/m.test(
          command.stderr
        )
      ) {
        throw new Error('Pi failed to load its MCP tools');
      }
      if (!command.ok && processStopReason(command) !== 'timeout') {
        throw new Error(`Pi exited with code ${command.exitCode}`);
      }
      return { command, raw: command.stdout };
    },
  };
}
