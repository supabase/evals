/**
 * Pi transcript parser — for `pi --mode json -p "<prompt>"` (CLI 1.8).
 *
 * The stream is newline-delimited agent events. Completed messages arrive as
 * `{"type":"message_end","message":{role,content,timestamp,…}}` and are the
 * source of truth (`message_update` deltas are ignored):
 *   - `user`: the prompt (`content` text parts).
 *   - `assistant`: `content[]` of `text` / `thinking` / `toolCall {id,name,
 *     arguments}`, plus `usage`, `stopReason`, `responseId`, `errorMessage`.
 *   - `toolResult`: `{toolCallId, toolName, content, details, isError}`.
 * `tool_execution_end` precedes its `toolResult` message and is the only record
 * carrying `result.structuredContent`, so it is buffered by `toolCallId`.
 */

import { isRecord, parseJsonlRecords } from '../../json.js';
import type {
  ParsedTranscript,
  RequestUsage,
  ToolCall,
  TranscriptEvent,
} from '../../transcript/types.js';
import type {
  AgentTranscriptParser,
  ParseContext,
} from '../../parsers/types.js';
import {
  normalizeToolName,
  type AgentToolMap,
} from '../../parsers/shared/normalize.js';
import {
  extractArgs,
  extractLoadedSkillsFromText,
  type ArgFieldMap,
} from '../../parsers/shared/extract.js';

/** Pi built-in tools (`pi-coding-agent/dist/core/tools`) → canonical names. */
const PI_TOOLS: AgentToolMap = {
  tools: {
    read: 'file_read',
    write: 'file_write',
    edit: 'file_edit',
    bash: 'shell',
    powershell: 'shell',
    grep: 'grep',
    find: 'glob',
    ls: 'list_dir',
  },
};

/** Pi file/search tools take `path`; bash/powershell take `command`. */
const PI_ARG_FIELDS: ArgFieldMap = {
  path: ['path'],
  command: ['command'],
  url: ['url'],
};

/** pi-mcp `createMcpToolName` replaces every char outside `[A-Za-z0-9_]`. */
const sanitizeServer = (value: string) => value.replace(/[^A-Za-z0-9_]/g, '_');

/**
 * The configured server an MCP tool name came from: built-in MCP names tools
 * `mcp__<sanitized server>__<tool>`, pi-mcp-adapter `mcp__<server>_<tool>`.
 */
function mcpToolCall(originalName: string, mcpServerNames: string[]): ToolCall {
  const rest = originalName.slice('mcp__'.length);
  const prefixes = mcpServerNames
    .flatMap((server) => [
      { server, prefix: `${sanitizeServer(server)}__` },
      { server, prefix: `${server}_` },
    ])
    .sort((a, b) => b.prefix.length - a.prefix.length);
  for (const { server, prefix } of prefixes) {
    if (rest.startsWith(prefix)) {
      return { kind: 'mcp', server, toolName: rest.slice(prefix.length) };
    }
  }
  const split = rest.indexOf('__');
  if (split > 0) {
    return {
      kind: 'mcp',
      server: rest.slice(0, split),
      toolName: rest.slice(split + 2),
    };
  }
  return { kind: 'other', toolName: originalName };
}

/** The tool part after `server`, or the whole name when the adapter truncated it. */
function toolNameAfter(originalName: string, server: string): string {
  const call = mcpToolCall(originalName, [server]);
  return call.kind === 'mcp' && call.server === server
    ? call.toolName
    : originalName;
}

/**
 * An assistant `message_end`'s usage as `ModelUsage` fields. Pi's `input`
 * excludes `cacheRead`/`cacheWrite`, and `output` already includes reasoning.
 */
export function messageUsage(
  record: Record<string, unknown>
): RequestUsage | undefined {
  if (record.type !== 'message_end' || !isRecord(record.message)) return;
  const message = record.message;
  if (message.role !== 'assistant' || !isRecord(message.usage)) return;
  const usage = message.usage;
  const cacheRead = Number(usage.cacheRead) || 0;
  const cacheWrite = Number(usage.cacheWrite) || 0;
  return {
    inputTokens: (Number(usage.input) || 0) + cacheRead + cacheWrite,
    cacheReadInputTokens: cacheRead,
    cacheWriteInputTokens: cacheWrite,
    outputTokens: Number(usage.output) || 0,
  };
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function toISO(value: unknown): string | undefined {
  if (typeof value === 'number') return new Date(value).toISOString();
  return str(value);
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((p) => (isRecord(p) && p.type === 'text' ? str(p.text) : undefined))
    .filter((t) => t !== undefined)
    .join('');
}

function toolCallEvent(
  part: Record<string, unknown>,
  base: Pick<TranscriptEvent, 'timestamp' | 'requestId' | 'usage'>,
  mcpServerNames: string[],
  execEnd: Record<string, unknown> | undefined
): TranscriptEvent {
  const originalName = str(part.name) ?? 'unknown';
  const args = isRecord(part.arguments) ? part.arguments : {};
  const isMcp = originalName.startsWith('mcp__');
  const name = normalizeToolName(originalName, PI_TOOLS);
  const details = detailsOf(execEnd);
  // Results carry the unsanitized server (and, on success, the tool), which beats prefix matching.
  const resultServer = str(details?.server);
  const call: ToolCall = !isMcp
    ? { kind: 'other', toolName: originalName }
    : resultServer
      ? {
          kind: 'mcp',
          server: resultServer,
          toolName:
            str(details?.tool) ?? toolNameAfter(originalName, resultServer),
        }
      : mcpToolCall(originalName, mcpServerNames);
  const tool: NonNullable<TranscriptEvent['tool']> = {
    name: isMcp ? 'tool_use' : name,
    originalName,
    call,
    id: str(part.id),
    args,
  };
  if (!isMcp) {
    const { path, command, url } = extractArgs(args, PI_ARG_FIELDS);
    if (path) tool.path = path;
    if (command) tool.command = command;
    if (url) tool.url = url;
    const skills = extractLoadedSkillsFromText(path ?? command ?? '');
    if (skills.length > 0) tool.loadedSkills = skills;
  }
  return { ...base, type: 'tool_call', tool, raw: part };
}

function detailsOf(
  execEnd: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  const result = isRecord(execEnd?.result) ? execEnd.result : undefined;
  return isRecord(result?.details) ? result.details : undefined;
}

/** Full CallToolResult (extension) → structuredContent (built-in MCP) → `{content}`. */
function toolResultBody(
  message: Record<string, unknown>,
  execEnd: Record<string, unknown> | undefined
): unknown {
  const result = isRecord(execEnd?.result) ? execEnd.result : undefined;
  const details = isRecord(result?.details)
    ? result.details
    : isRecord(message.details)
      ? message.details
      : undefined;
  if (isRecord(details?.mcpResult)) return details.mcpResult;
  if (isRecord(result?.structuredContent)) return result.structuredContent;
  return { content: result?.content ?? message.content };
}

function messageToEvents(
  message: Record<string, unknown>,
  record: Record<string, unknown>,
  index: number,
  mcpServerNames: string[],
  execEnds: Map<string, Record<string, unknown>>
): TranscriptEvent[] {
  const timestamp = toISO(message.timestamp);
  switch (message.role) {
    case 'user': {
      const text = textOf(message.content);
      return text
        ? [
            {
              timestamp,
              type: 'message',
              role: 'user',
              content: text,
              raw: record,
            },
          ]
        : [];
    }
    case 'assistant': {
      const base = {
        timestamp,
        // Pi omits `responseId` for some providers; the stream index still
        // groups one request's events.
        requestId: str(message.responseId) ?? `pi-${index}`,
        usage: messageUsage(record),
      };
      const events: TranscriptEvent[] = [];
      const parts = Array.isArray(message.content) ? message.content : [];
      for (const part of parts) {
        if (!isRecord(part)) continue;
        if (
          part.type === 'text' &&
          typeof part.text === 'string' &&
          part.text
        ) {
          events.push({
            ...base,
            type: 'message',
            role: 'assistant',
            content: part.text,
            raw: part,
          });
        } else if (
          part.type === 'thinking' &&
          typeof part.thinking === 'string' &&
          part.thinking
        ) {
          events.push({
            ...base,
            type: 'thinking',
            content: part.thinking,
            raw: part,
          });
        } else if (part.type === 'toolCall') {
          events.push(
            toolCallEvent(
              part,
              base,
              mcpServerNames,
              execEnds.get(str(part.id) ?? '')
            )
          );
        }
      }
      if (message.stopReason === 'error' || message.stopReason === 'aborted') {
        events.push({
          ...base,
          type: 'error',
          content:
            str(message.errorMessage) ?? `stopReason: ${message.stopReason}`,
          raw: record,
        });
      }
      // A request with no content still gets an LLM span for its usage.
      if (events.length === 0) {
        events.push({
          ...base,
          type: 'message',
          role: 'assistant',
          content: '',
        });
      }
      return events;
    }
    case 'toolResult': {
      const id = str(message.toolCallId);
      const execEnd = id ? execEnds.get(id) : undefined;
      const originalName = str(message.toolName) ?? 'unknown';
      const isMcp = originalName.startsWith('mcp__');
      const isError = message.isError === true || execEnd?.isError === true;
      return [
        {
          timestamp,
          type: 'tool_result',
          tool: {
            name: isMcp
              ? 'tool_use'
              : normalizeToolName(originalName, PI_TOOLS),
            originalName,
            id,
            result: toolResultBody(message, execEnd),
            success: !isError,
          },
          raw: record,
        },
      ];
    }
    default:
      return [];
  }
}

export const piParser: AgentTranscriptParser = {
  parseTranscript(raw: string, ctx?: ParseContext): ParsedTranscript {
    const { records, errors } = parseJsonlRecords(raw);
    const mcpServerNames = ctx?.mcpServerNames ?? [];
    // The call's message_end precedes its tool_execution_end, so index those
    // first to give calls the result's exact server/tool attribution.
    const execEnds = new Map<string, Record<string, unknown>>();
    for (const record of records) {
      if (
        record.type === 'tool_execution_end' &&
        typeof record.toolCallId === 'string'
      ) {
        execEnds.set(record.toolCallId, record);
      }
    }
    const events: TranscriptEvent[] = [];
    records.forEach((record, index) => {
      if (record.type !== 'message_end' || !isRecord(record.message)) return;
      try {
        events.push(
          ...messageToEvents(
            record.message,
            record,
            index,
            mcpServerNames,
            execEnds
          )
        );
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e));
      }
    });
    return { events, errors };
  },
};
