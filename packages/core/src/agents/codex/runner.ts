/**
 * Codex runner. Headless via `codex exec --json` (newline-delimited thread/turn/
 * item events on stdout; see ./parser.ts). Like Claude Code, it runs in
 * both modes: the sandbox carries its shell/file tools in either case, and tools
 * mode just drops the Supabase CLI + local stack so Supabase access goes through
 * MCP (`~/.codex/config.toml`). Runs under `--dangerously-bypass-approvals-and-
 * sandbox` — the eval sandbox is the isolation boundary.
 */

import type { ChatModel } from 'openai/resources/shared';
import type { McpServerConfig } from '../../index.js';
import { isRecord, parseJsonlRecords } from '../../json.js';
import type { AgentRunner } from '../types.js';
import { enrichFromRollout } from './parser.js';
import {
  npmGlobalBin,
  npmInstallGlobal,
  processStopReason,
  shellQuote,
  writeSandboxFile,
} from '../shared.js';

// ChatModel is a closed union; widen so newer/codex-specific ids still type.
export type CodexModel = ChatModel | (string & {});

const CODEX_CONFIG_PATH = '"$HOME/.codex/config.toml"';

export const codexRunner: AgentRunner<CodexModel> = {
  id: 'codex',
  displayName: 'OpenAI Codex',
  apiKeyEnvVar: 'OPENAI_API_KEY',
  cliPackage: '@openai/codex',
  // Pinned: Codex's --json event schema evolves; bump deliberately and re-check
  // the parser. See ./parser.ts.
  defaultCliVersion: '0.154.0',
  defaultModel: 'gpt-5.4',
  sessionDir: '"$HOME/.codex/sessions"',

  async install(sandbox, version, apiKey) {
    await npmInstallGlobal(
      sandbox,
      `${this.cliPackage}@${version}`,
      this.displayName
    );
    // Persist API-key auth to ~/.codex/auth.json (read the key from stdin so it
    // never lands in argv or the process table).
    const codex = npmGlobalBin('codex');
    const login = await sandbox.exec(
      `printenv OPENAI_API_KEY | ${codex} login --with-api-key`,
      {
        env: { OPENAI_API_KEY: apiKey },
      }
    );
    if (!login.ok) {
      throw new Error(`Codex login failed: ${login.stderr || login.stdout}`);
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
    const codex = npmGlobalBin('codex');
    if (Object.keys(mcpServers).length > 0) {
      await sandbox.exec(`mkdir -p "$HOME/.codex"`);
      await writeSandboxFile(
        sandbox,
        CODEX_CONFIG_PATH,
        buildCodexConfig(mcpServers)
      );
    }

    const flags = [
      'exec',
      '--json',
      // The workspace may not be a git repo; don't refuse to run.
      '--skip-git-repo-check',
      // The sandbox is the isolation boundary — let Codex run commands freely.
      '--dangerously-bypass-approvals-and-sandbox',
      // No anonymous usage pings during a run.
      // https://learn.chatgpt.com/docs/config-file/config-advanced
      `-c ${shellQuote('analytics.enabled=false')}`,
      `-m ${shellQuote(model)}`,
      // Reasoning effort via config override; omitted leaves Codex's default.
      // The value is parsed as TOML, so pass it as a quoted TOML string.
      ...(reasoningEffort
        ? [`-c ${shellQuote(`model_reasoning_effort="${reasoningEffort}"`)}`]
        : []),
      // Read the prompt from stdin.
      '-',
    ].join(' ');

    // The staged task file, fed on stdin.
    const command = await sandbox.exec(
      `cat ${userPromptPath} | ${codex} ${flags}`,
      { timeoutMs: timeoutSec * 1000, env: { OPENAI_API_KEY: apiKey } }
    );
    const authError = startupAuthError(command.stdout);
    if (authError) {
      throw new Error(`Codex could not authenticate: ${authError}`);
    }
    return { command, raw: command.stdout };
  },

  async enrichEvents(sandbox, events) {
    const rollout = await sandbox.exec(
      `cat "$(ls -t "$HOME"/.codex/sessions/*/*/*/rollout-*.jsonl 2>/dev/null | head -1)"`
    );
    if (!rollout.ok) return;
    const promptAt = enrichFromRollout(events, rollout.stdout);
    // The --json stream has no per-response boundary, but the rollout logs one
    // token_count event per model response.
    return { stepCount: countModelResponses(rollout.stdout), promptAt };
  },

  deriveStopReason(raw, command) {
    // `codex exec` exits 0 even when a turn fails, so the process result alone
    // can't tell a clean stop from an agent-level failure. Trust the terminal
    // stream event: `turn.completed` = clean stop, `turn.failed`/`error` =
    // failure. Only when there's no terminal event (crash / kill / timeout) do
    // we fall back to the process-exit heuristic.
    switch (terminalOutcome(raw)) {
      case 'completed':
        return 'stop';
      case 'failed':
        return 'error';
      default:
        return processStopReason(command);
    }
  },

  extractUsage(raw, model) {
    if (!raw) return undefined;
    const { records } = parseJsonlRecords(raw);
    let sawUsage = false;
    const usage = {
      model,
      inputTokens: 0,
      cacheReadInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 0,
    };
    for (const record of records) {
      if (record.type !== 'turn.completed' || !isRecord(record.usage)) continue;
      sawUsage = true;
      usage.inputTokens += Number(record.usage.input_tokens) || 0;
      usage.cacheReadInputTokens +=
        Number(record.usage.cached_input_tokens) || 0;
      usage.cacheWriteInputTokens +=
        Number(record.usage.cache_write_input_tokens) || 0;
      usage.outputTokens += Number(record.usage.output_tokens) || 0;
    }
    return sawUsage ? [usage] : undefined;
  },
};

/** Model responses in a Codex session rollout, one `token_count` event each. */
export function countModelResponses(rollout: string): number | undefined {
  const { records } = parseJsonlRecords(rollout);
  const n = records.filter(
    (r) =>
      r.type === 'event_msg' &&
      isRecord(r.payload) &&
      r.payload.type === 'token_count'
  ).length;
  return n || undefined;
}

/**
 * The provider's message when it answered 401 before the agent did anything.
 * There is no work to score, so the run should error instead of failing.
 */
function startupAuthError(raw: string): string | undefined {
  for (const record of parseJsonlRecords(raw).records) {
    if (record.type === 'turn.failed') {
      const message = isRecord(record.error) ? record.error.message : undefined;
      return typeof message === 'string' &&
        /^unexpected status 401\b/.test(message)
        ? message
        : undefined;
    }
    // Codex reports its own warnings and reconnects before the first response.
    const isStartupEvent =
      record.type === 'thread.started' ||
      record.type === 'turn.started' ||
      record.type === 'error' ||
      (isRecord(record.item) && record.item.type === 'error');
    if (!isStartupEvent) return undefined;
  }
  return undefined;
}

/** The last turn-level outcome in a `codex exec --json` stream, if any. */
function terminalOutcome(
  raw: string | undefined
): 'completed' | 'failed' | undefined {
  if (!raw) return undefined;
  const { records } = parseJsonlRecords(raw);
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const type = records[i].type;
    if (type === 'turn.completed') return 'completed';
    if (type === 'turn.failed' || type === 'error') return 'failed';
  }
  return undefined;
}

/**
 * Codex's `~/.codex/config.toml` MCP schema:
 *   [mcp_servers.<name>]
 *   command = "npx"
 *   args = ["…"]
 *   env = { KEY = "val" }
 * or, for streamable HTTP:
 *   url = "http://…/mcp"
 *   http_headers = { Authorization = "Bearer …" }
 */
function buildCodexConfig(servers: Record<string, McpServerConfig>): string {
  const blocks: string[] = [];
  for (const [name, server] of Object.entries(servers)) {
    const lines = [`[mcp_servers.${tomlKey(name)}]`];
    if (server.type === 'http') {
      lines.push(`url = ${tomlString(server.url)}`);
      if (server.headers && Object.keys(server.headers).length > 0) {
        lines.push(`http_headers = ${tomlInlineTable(server.headers)}`);
      }
      blocks.push(lines.join('\n'));
      continue;
    }
    lines.push(`command = ${tomlString(server.command)}`);
    if (server.args?.length) {
      lines.push(`args = [${server.args.map(tomlString).join(', ')}]`);
    }
    if (server.env && Object.keys(server.env).length > 0) {
      lines.push(`env = ${tomlInlineTable(server.env)}`);
    }
    blocks.push(lines.join('\n'));
  }
  return blocks.join('\n\n') + '\n';
}

function tomlInlineTable(values: Record<string, string>): string {
  const entries = Object.entries(values)
    .map(([k, v]) => `${tomlKey(k)} = ${tomlString(v)}`)
    .join(', ');
  return `{ ${entries} }`;
}

/** TOML basic string — JSON string escaping is a valid subset. */
function tomlString(value: string): string {
  return JSON.stringify(value);
}

/** A bare TOML key if safe, else a quoted key. */
function tomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}
