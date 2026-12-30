/**
 * Pi runner. Headless via `pi -p <message> --mode json` (the CLI streams
 * newline-delimited event records to stdout; see ./parser.ts).
 *
 * Pi is multi-provider and addresses models as `provider/id`, so the runner is
 * built per-model and takes `modelProvider` and the API key env var from the
 * provider prefix.
 *
 * MCP servers go to Pi's user config, outside the scored workspace: Pi's
 * built-in MCP reads `~/.pi/agent/mcp.json`; with `mcpApps`, pi-mcp-adapter
 * replaces it and reads `~/.pi/agent/mcp-adapter.json`, with
 * ./mcp-apps-guard.ts loaded next to it.
 */

import { readFileSync } from 'node:fs';
import { stripVTControlCharacters } from 'node:util';
import type { McpConfig } from 'pi-mcp-adapter/types';
import type { McpServerConfig } from '../../index.js';
import type { ModelProvider } from '../../eval-metadata.js';
import { modelProviderSchema } from '../../eval-metadata.js';
import { isRecord, parseJsonlRecords } from '../../json.js';
import type { AgentRunner } from '../types.js';
import type { GuardStatus } from './mcp-apps-guard.js';
import { messageUsage } from './parser.js';
import {
  INSTALL_TIMEOUT_MS,
  SCRATCH,
  npmGlobalBin,
  npmInstallGlobal,
  processStopReason,
  shellQuote,
  writeSandboxFile,
} from '../shared.js';

/** Pi model id, `provider/id` (e.g. `openai/gpt-6-luna`). */
export type PiModel = string;

export const DEFAULT_PI_MODEL: PiModel = 'openai/gpt-6-luna';

/** MCP protocol revision Pi negotiates; `auto` is Pi's default. */
export type PiMcpProtocol = 'auto' | '2026-07-28';

/** Keep the catalog's `pi-mcp-adapter` on the same version. */
export const PI_MCP_ADAPTER_VERSION = '7.0.1';

const API_KEY_ENV_VARS: Partial<Record<ModelProvider, string>> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
};

/** The `provider` prefix of a Pi model id, as results metadata. */
export function providerForModel(model: string): ModelProvider {
  const provider = modelProviderSchema.safeParse(model.split('/')[0]);
  if (!provider.success || !API_KEY_ENV_VARS[provider.data]) {
    throw new Error(
      `Unsupported Pi model "${model}". Expected provider/id with one of: ${Object.keys(API_KEY_ENV_VARS).join(', ')}.`
    );
  }
  return provider.data;
}

const AGENT_DIR = '"$HOME/.pi/agent"';
const ADAPTER_DIR = `${SCRATCH}/pi-adapter`;
// Next to the adapter install, so the guard's `pi-mcp-adapter/types` import resolves.
const GUARD_PATH = `${ADAPTER_DIR}/mcp-apps-guard.ts`;
const STATUS_PATH = `${ADAPTER_DIR}/mcp-status.json`;
// Mirror the guard's exports: it is staged in the sandbox, not imported.
export const REQUIRED_SERVERS_ENV = 'PI_MCP_REQUIRED_SERVERS';
export const STATUS_FILE_ENV = 'PI_MCP_STATUS_FILE';

export function createPiRunner(
  model: PiModel,
  options: { mcpProtocol?: PiMcpProtocol; mcpApps?: boolean } = {}
): AgentRunner<PiModel> {
  const provider = providerForModel(model);
  const mcpApps = options.mcpApps ?? false;
  return {
    id: 'pi',
    displayName: 'Pi',
    apiKeyEnvVar: API_KEY_ENV_VARS[provider]!,
    modelProvider: provider,
    cliPackage: '@earendil-works/pi-coding-agent',
    // Pinned: the --mode json event schema evolves; bump deliberately and
    // re-check the parser. Keep the catalog's pi packages on the same version.
    defaultCliVersion: '1.8.0',
    defaultModel: DEFAULT_PI_MODEL,
    sessionDir: `${AGENT_DIR}/sessions`,

    async install(sandbox, version) {
      await npmInstallGlobal(
        sandbox,
        `${this.cliPackage}@${version}`,
        this.displayName
      );
      if (!mcpApps) return;
      const adapter = await sandbox.exec(
        `npm install --ignore-scripts --prefix ${ADAPTER_DIR} pi-mcp-adapter@${PI_MCP_ADAPTER_VERSION}`,
        { timeoutMs: INSTALL_TIMEOUT_MS }
      );
      if (!adapter.ok) {
        throw new Error(
          `pi-mcp-adapter install failed: ${adapter.stderr || adapter.stdout}`
        );
      }
      await writeSandboxFile(
        sandbox,
        GUARD_PATH,
        readFileSync(new URL('./mcp-apps-guard.ts', import.meta.url), 'utf8')
      );
    },

    async exec({
      sandbox,
      model,
      apiKey,
      userPromptPath,
      mcpServers,
      reasoningEffort,
      timeoutSec,
    }) {
      const serverNames = Object.keys(mcpServers);
      // With no servers the adapter falls back to its `mcp` proxy, which the guard rejects.
      if (mcpApps && serverNames.length === 0) {
        throw new Error('Pi MCP Apps needs at least one MCP server');
      }
      await sandbox.exec(
        `mkdir -p ${AGENT_DIR}${mcpApps ? ` && rm -f ${STATUS_PATH}` : ''}`
      );
      await writeSandboxFile(
        sandbox,
        `${AGENT_DIR}/${mcpApps ? 'mcp-adapter.json' : 'mcp.json'}`,
        mcpApps
          ? buildPiAdapterConfig(mcpServers, options.mcpProtocol)
          : buildPiMcpConfig(mcpServers, options.mcpProtocol)
      );
      if (!mcpApps && serverNames.length > 0) {
        // Built-in MCP skips an unreachable server silently, so check first.
        const check = await sandbox.exec(
          `${npmGlobalBin('pi')} mcp list --json`,
          { timeoutMs: 30_000 }
        );
        if (!check.ok) {
          throw new Error(
            `Pi could not connect to its MCP servers: ${notConnectedServers(check.stdout) || `pi mcp list exited ${check.exitCode}`}`
          );
        }
      }

      const flags = [
        `-p "$(cat ${userPromptPath})"`,
        '--mode json',
        `--model ${shellQuote(model)}`,
        ...(reasoningEffort
          ? [`--thinking ${shellQuote(reasoningEffort)}`]
          : []),
        // Trust project-local resources (skills) without a prompt.
        '--approve',
        ...(mcpApps
          ? [
              '--no-mcp',
              `-e ${ADAPTER_DIR}/node_modules/pi-mcp-adapter/index.ts`,
              `-e ${GUARD_PATH}`,
            ]
          : []),
      ].join(' ');

      // An assignment prefix, so the shell expands $HOME in the path.
      const statusEnv = mcpApps ? `${STATUS_FILE_ENV}=${STATUS_PATH} ` : '';
      const command = await sandbox.exec(
        `${statusEnv}${npmGlobalBin('pi')} ${flags} < /dev/null`,
        {
          timeoutMs: timeoutSec * 1000,
          env: {
            [this.apiKeyEnvVar]: apiKey,
            PI_SKIP_VERSION_CHECK: '1',
            ...(mcpApps
              ? {
                  // Headless: no browser for MCP App views.
                  MCP_UI_VIEWER: 'none',
                  // Only the staged mcp-adapter.json, not project or other MCP configs.
                  PI_MCP_CONFIG_MODE: 'exclusive',
                  [REQUIRED_SERVERS_ENV]: JSON.stringify(serverNames),
                }
              : {}),
          },
        }
      );
      // Pi only logs extension and MCP failures, so only the guard's status file makes an attempt scoreable.
      if (mcpApps) {
        const status = await sandbox.exec(`cat ${STATUS_PATH}`);
        const failure = startupFailure(
          status.ok ? guardStatus(status.stdout) : undefined,
          command
        );
        if (failure) throw new Error(`Pi MCP startup failed: ${failure}`);
      }
      return { command, raw: command.stdout };
    },

    deriveStopReason(raw, command) {
      const last = assistantMessages(raw).at(-1);
      const reason =
        typeof last?.stopReason === 'string' ? last.stopReason : undefined;
      if (reason === 'stop') return 'stop';
      // A terminal `toolUse` means the run stopped mid-loop; fall back to the process.
      if (reason && reason !== 'toolUse') return reason;
      return processStopReason(command);
    },

    extractStepCount(raw) {
      return assistantMessages(raw).length || undefined;
    },

    extractUsage(raw, model) {
      if (!raw) return undefined;
      const usage = {
        model,
        inputTokens: 0,
        cacheReadInputTokens: 0,
        cacheWriteInputTokens: 0,
        outputTokens: 0,
      };
      let sawUsage = false;
      for (const record of parseJsonlRecords(raw).records) {
        const step = messageUsage(record);
        if (!step) continue;
        sawUsage = true;
        usage.inputTokens += step.inputTokens;
        usage.cacheReadInputTokens += step.cacheReadInputTokens;
        usage.cacheWriteInputTokens += step.cacheWriteInputTokens;
        usage.outputTokens += step.outputTokens;
      }
      return sawUsage ? [usage] : undefined;
    },
  };
}

/** Completed assistant messages: one per model response. */
function assistantMessages(raw: string | undefined): Record<string, unknown>[] {
  if (!raw) return [];
  const messages: Record<string, unknown>[] = [];
  for (const record of parseJsonlRecords(raw).records) {
    if (record.type !== 'message_end' || !isRecord(record.message)) continue;
    if (record.message.role === 'assistant') messages.push(record.message);
  }
  return messages;
}

function guardStatus(json: string): GuardStatus | undefined {
  try {
    return JSON.parse(json) as GuardStatus;
  } catch {
    return undefined;
  }
}

/** Why the guard did not report ready, as its server states or a fixed category. Raw stderr can hold URLs or response bodies. */
function startupFailure(
  status: GuardStatus | undefined,
  command: { stderr: string; exitCode: number | null }
): string | undefined {
  if (status?.ready === true) return;
  if (status?.notReady?.length) return status.notReady.join(', ');
  const stderr = stripVTControlCharacters(command.stderr);
  if (/^(Error: )?Failed to load extension/m.test(stderr)) {
    return 'an extension failed to load';
  }
  return `no MCP readiness signal (exit ${command.exitCode})`;
}

/** `name (state)` of each server `pi mcp list --json` did not connect, without URLs or args. */
function notConnectedServers(listJson: string): string {
  try {
    const { servers } = JSON.parse(listJson) as {
      servers: { name: string; state: string }[];
    };
    return servers
      .filter((s) => s.state !== 'connected')
      .map((s) => `${s.name} (${s.state})`)
      .join(', ');
  } catch {
    return '';
  }
}

/**
 * Pi's `mcp.json`: a `command` selects stdio, a `url` streamable HTTP. `direct`
 * exposure gives each tool its own call in the transcript; Pi's default
 * `codemode` hides calls inside scripts.
 */
export function buildPiMcpConfig(
  servers: Record<string, McpServerConfig>,
  protocol?: PiMcpProtocol
): string {
  const mcpServers = Object.fromEntries(
    Object.entries(servers).map(([name, server]) => [
      name,
      {
        ...(server.type === 'http'
          ? {
              url: server.url,
              ...(server.headers ? { headers: server.headers } : {}),
            }
          : {
              command: server.command,
              args: server.args ?? [],
              ...(server.env ? { env: server.env } : {}),
            }),
        exposure: 'direct',
        ...(protocol ? { protocol } : {}),
      },
    ])
  );
  return JSON.stringify({ mcpServers }, null, 2);
}

/**
 * pi-mcp-adapter's `mcp-adapter.json`, matching the built-in config: each tool
 * is its own direct call, without the `mcp` proxy or resource tools.
 */
export function buildPiAdapterConfig(
  servers: Record<string, McpServerConfig>,
  protocol?: PiMcpProtocol
): string {
  const config = {
    mcpServers: Object.fromEntries(
      Object.entries(servers).map(([name, server]) => [
        name,
        {
          ...(server.type === 'http'
            ? {
                url: server.url,
                ...(server.headers ? { headers: server.headers } : {}),
              }
            : {
                command: server.command,
                args: server.args ?? [],
                ...(server.env ? { env: server.env } : {}),
              }),
          directTools: true,
          // Connect at start, so the guard sees every server's status before the first request.
          lifecycle: 'eager' as const,
          ...(protocol ? { protocolVersion: protocol } : {}),
        },
      ])
    ),
    settings: {
      toolPrefix: 'mcp' as const,
      directToolResultDetails: 'bounded' as const,
      // Keep raw results (with `_meta`) in the transcript; the model's view stays guarded.
      outputGuard: { detailsMaxBytes: 4 * 1024 * 1024 },
      namespaceProxyTools: false,
      disableProxyTool: true,
      // Resource reads are not tools in the built-in config either.
      exposeResources: false,
    },
  } satisfies McpConfig;
  return JSON.stringify(config, null, 2);
}
