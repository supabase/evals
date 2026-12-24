/**
 * Claude Code runner. Headless via `claude -p --output-format stream-json`
 * (Anthropic's recommended programmatic path — events stream to stdout, no
 * on-disk session-file race). See ./parser.ts for the transcript.
 */

import type { Model as AnthropicModel } from '@anthropic-ai/sdk/resources/messages';
import type { McpServerConfig } from '../../index.js';
import { isRecord, parseJsonlRecords } from '../../json.js';
import type { AgentRunner } from '../types.js';
import { sessionPromptAt, sessionRequestUsage } from './parser.js';
import {
  npmGlobalBin,
  npmInstallGlobal,
  processStopReason,
  shellQuote,
  writeSandboxFile,
} from '../shared.js';

const MCP_CONFIG_PATH = '"$HOME/.eval/mcp.json"';

export const claudeCodeRunner: AgentRunner<AnthropicModel> & {
  tools?: string[];
} = {
  id: 'claude-code',
  displayName: 'Claude Code',
  apiKeyEnvVar: 'ANTHROPIC_API_KEY',
  cliPackage: '@anthropic-ai/claude-code',
  // Pinned: Claude Code's transcript format evolves; bump deliberately and
  // re-check the parser. See ./parser.ts.
  defaultCliVersion: '2.1.310',
  defaultModel: 'claude-sonnet-4-6',
  sessionDir: '"$HOME/.claude/projects"',

  async enrichEvents(sandbox, events) {
    const session = await sandbox.exec(`cat ${this.sessionDir}/*/*.jsonl`);
    if (!session.ok) return;
    const usage = sessionRequestUsage(session.stdout);
    for (const event of events) {
      const request = event.requestId && usage.get(event.requestId);
      if (request) event.usage = request;
    }
    return { promptAt: sessionPromptAt(session.stdout) };
  },

  async install(sandbox, version) {
    await npmInstallGlobal(
      sandbox,
      `${this.cliPackage}@${version}`,
      this.displayName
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
    const claude = npmGlobalBin('claude');
    const serverNames = Object.keys(mcpServers);

    let mcpFlags: string[] = [];
    if (serverNames.length > 0) {
      await writeSandboxFile(
        sandbox,
        MCP_CONFIG_PATH,
        buildMcpConfig(mcpServers)
      );
      // Load only our servers; ignore any .mcp.json in the workspace.
      mcpFlags = [`--mcp-config ${MCP_CONFIG_PATH}`, '--strict-mcp-config'];
    }

    const flags = [
      '--print',
      // Newline-delimited JSON events on stdout (requires --verbose).
      '--output-format stream-json',
      '--verbose',
      `--model ${shellQuote(model)}`,
      // Reasoning effort for the session; omitted leaves Claude Code's default.
      ...(reasoningEffort ? [`--effort ${shellQuote(reasoningEffort)}`] : []),
      ...mcpFlags,
      ...(this.tools ? [`--tools ${shellQuote(this.tools.join(','))}`] : []),
      // The sandbox is the isolation boundary, so skip permission prompts and
      // give the agent its native toolset, or the subset in `tools`.
      '--dangerously-skip-permissions',
    ].join(' ');

    // Prompt on stdin: `claude -p` with no positional reads it from stdin.
    const command = await sandbox.exec(
      `cat ${userPromptPath} | ${claude} ${flags}`,
      {
        timeoutMs: timeoutSec * 1000,
        env: {
          ANTHROPIC_API_KEY: apiKey,
          // No auto-updates, telemetry, release notes, or feature-flag fetches
          // during a run. https://code.claude.com/docs/en/env-vars
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          // Skips the haiku call that titles the session, which would otherwise
          // show up as a second model in usage.
          CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1',
        },
      }
    );
    return { command, raw: command.stdout };
  },

  deriveStopReason(raw, command) {
    // Final stream-json line: `{ type: "result", subtype, is_error, ... }`.
    const result = lastResultEvent(raw);
    const subtype =
      typeof result?.subtype === 'string' ? result.subtype : undefined;
    if (subtype && subtype !== 'success') return subtype; // e.g. error_max_turns
    // An API failure can still have subtype "success" with is_error set.
    if (result?.is_error === true) return 'error';
    if (subtype === 'success') return 'stop';
    return processStopReason(command);
  },

  extractStepCount(raw) {
    const n = lastResultEvent(raw)?.num_turns;
    return typeof n === 'number' ? n : undefined;
  },

  extractUsage(raw) {
    // `modelUsage` covers every model the run called, unlike the sibling
    // `usage` aggregate. Anthropic's input count excludes both cache buckets.
    const byModel = lastResultEvent(raw)?.modelUsage;
    if (!isRecord(byModel)) return undefined;
    return Object.entries(byModel).flatMap(([model, u]) => {
      if (!isRecord(u)) return [];
      const cacheRead = Number(u.cacheReadInputTokens) || 0;
      const cacheWrite = Number(u.cacheCreationInputTokens) || 0;
      return [
        {
          model,
          inputTokens: (Number(u.inputTokens) || 0) + cacheRead + cacheWrite,
          cacheReadInputTokens: cacheRead,
          cacheWriteInputTokens: cacheWrite,
          outputTokens: Number(u.outputTokens) || 0,
        },
      ];
    });
  },
};

/**
 * Claude Code's `--mcp-config` schema: `{ mcpServers: { name: {type, command, args, env} } }`,
 * or `{type: "http", url, headers}` for HTTP.
 * https://code.claude.com/docs/en/mcp
 */
function buildMcpConfig(servers: Record<string, McpServerConfig>): string {
  const mcpServers: Record<string, unknown> = {};
  for (const [name, server] of Object.entries(servers)) {
    mcpServers[name] =
      server.type === 'http'
        ? {
            type: 'http',
            url: server.url,
            ...(server.headers ? { headers: server.headers } : {}),
          }
        : {
            type: 'stdio',
            command: server.command,
            ...(server.args ? { args: server.args } : {}),
            ...(server.env ? { env: server.env } : {}),
          };
  }
  return JSON.stringify({ mcpServers }, null, 2);
}

function lastResultEvent(
  raw: string | undefined
): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  const { records } = parseJsonlRecords(raw);
  return [...records].reverse().find((r) => r.type === 'result');
}
