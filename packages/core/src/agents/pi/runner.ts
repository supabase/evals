/**
 * Pi runner. Headless via `pi -p <message> --mode json` (the CLI streams
 * newline-delimited event records to stdout; see ./parser.ts).
 *
 * Pi is multi-provider and addresses models as `provider/id`, so the runner is
 * built per-model and takes `modelProvider` and the API key env var from the
 * provider prefix.
 *
 * MCP servers go to Pi's user config, `~/.pi/agent/mcp.json`, outside the
 * scored workspace. Extensions (e.g. MCP Apps, see ./mcp-apps-extension.ts)
 * are staged into scratch and loaded with `-e`.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { McpServerConfig } from '../../index.js';
import type { ModelProvider } from '../../eval-metadata.js';
import { modelProviderSchema } from '../../eval-metadata.js';
import { isRecord, parseJsonlRecords } from '../../json.js';
import type { AgentRunner } from '../types.js';
import { messageUsage } from './parser.js';
import {
  NPM_PREFIX,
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

/** A single-file Pi extension staged into the sandbox and loaded with `pi -e`. */
export interface PiExtension {
  /** Sandbox dir name; unique per run. */
  name: string;
  /** Host path of the entry; it may import only `node:*` and Pi's own dependencies. */
  entry: URL;
  /** Extra `pi` flags the extension needs (e.g. `--no-mcp` to replace built-in MCP). */
  flags?: string[];
}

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
const EXTENSIONS_DIR = `${SCRATCH}/pi-extensions`;
// Global npm installs nest a package's dependencies under its own dir.
const PI_NODE_MODULES = `${NPM_PREFIX}/lib/node_modules/@earendil-works/pi-coding-agent/node_modules`;

export function createPiRunner(
  model: PiModel,
  options: { mcpProtocol?: PiMcpProtocol; extensions?: PiExtension[] } = {}
): AgentRunner<PiModel> {
  const provider = providerForModel(model);
  const extensions = options.extensions ?? [];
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
      for (const extension of extensions) {
        const dir = `${EXTENSIONS_DIR}/${extension.name}`;
        // Resolve imports like `@earendil-works/pi-mcp` from Pi's own install, so they match its version.
        const link = await sandbox.exec(
          `mkdir -p ${dir} && ln -sfn ${PI_NODE_MODULES} ${dir}/node_modules`
        );
        if (!link.ok) {
          throw new Error(
            `Pi extension ${extension.name} staging failed: ${link.stderr}`
          );
        }
        await writeSandboxFile(
          sandbox,
          `${dir}/index.ts`,
          readFileSync(fileURLToPath(extension.entry), 'utf8')
        );
      }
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
      await sandbox.exec(`mkdir -p ${AGENT_DIR}`);
      await writeSandboxFile(
        sandbox,
        `${AGENT_DIR}/mcp.json`,
        buildPiMcpConfig(mcpServers, options.mcpProtocol)
      );

      const flags = [
        `-p "$(cat ${userPromptPath})"`,
        '--mode json',
        `--model ${shellQuote(model)}`,
        ...(reasoningEffort
          ? [`--thinking ${shellQuote(reasoningEffort)}`]
          : []),
        // Trust project-local resources (skills) without a prompt.
        '--approve',
        ...extensions.flatMap((extension) => [
          ...(extension.flags ?? []),
          `-e ${EXTENSIONS_DIR}/${extension.name}/index.ts`,
        ]),
      ].join(' ');

      const command = await sandbox.exec(
        `${npmGlobalBin('pi')} ${flags} < /dev/null`,
        {
          timeoutMs: timeoutSec * 1000,
          env: { [this.apiKeyEnvVar]: apiKey, PI_SKIP_VERSION_CHECK: '1' },
        }
      );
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
