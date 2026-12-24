import { isRecord, parseJsonlRecords } from '../../json.js';
import {
  extractArgs,
  extractLoadedSkillsFromText,
} from '../../parsers/shared/extract.js';
import {
  normalizeToolName,
  type AgentToolMap,
} from '../../parsers/shared/normalize.js';
import type { AgentTranscriptParser } from '../../parsers/types.js';
import type {
  ParsedTranscript,
  RequestUsage,
  ToolCall,
  TranscriptEvent,
} from '../../transcript/types.js';

const piTools: AgentToolMap = {
  tools: {
    read: 'file_read',
    write: 'file_write',
    edit: 'file_edit',
    bash: 'shell',
    grep: 'grep',
    find: 'glob',
    ls: 'list_dir',
  },
};
type Message = Record<string, unknown>;

function messages(records: Message[]) {
  return records.flatMap((record) =>
    record.type === 'message_end' && isRecord(record.message)
      ? [record.message]
      : []
  );
}

function usageOf({ usage }: Message): RequestUsage | undefined {
  if (!isRecord(usage)) return;
  const { input, output, cacheRead = 0, cacheWrite = 0 } = usage;
  if (
    typeof input !== 'number' ||
    typeof output !== 'number' ||
    typeof cacheRead !== 'number' ||
    typeof cacheWrite !== 'number'
  )
    return;
  return {
    inputTokens: input + cacheRead + cacheWrite,
    outputTokens: output,
    cacheReadInputTokens: cacheRead,
    cacheWriteInputTokens: cacheWrite,
  };
}

function text(parts: Message[]) {
  return parts
    .filter((p) => p.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text)
    .join('\n');
}

function identify(name: string, details: unknown, servers: string[]): ToolCall {
  // The adapter and native Pi use different separators. Prefer the original MCP names.
  if (
    isRecord(details) &&
    typeof details.server === 'string' &&
    typeof details.tool === 'string'
  ) {
    return { kind: 'mcp', server: details.server, toolName: details.tool };
  }
  for (const server of servers) {
    const native = `mcp__${server.replace(/[^a-zA-Z0-9_]/g, '_')}__`;
    const adapter = `mcp__${server}_`;
    const prefix = name.startsWith(native) ? native : adapter;
    if (name.startsWith(prefix)) {
      return { kind: 'mcp', server, toolName: name.slice(prefix.length) };
    }
  }
  return { kind: 'other', toolName: name };
}

function addUsage(
  totals: Map<string, RequestUsage>,
  message: Message,
  usage?: RequestUsage
) {
  if (
    usage &&
    typeof message.model === 'string' &&
    typeof message.provider === 'string'
  ) {
    const model = `${message.provider}/${message.model}`;
    const total = totals.get(model);
    if (!total) totals.set(model, { ...usage });
    else {
      total.inputTokens += usage.inputTokens;
      total.outputTokens += usage.outputTokens;
      total.cacheReadInputTokens += usage.cacheReadInputTokens;
      total.cacheWriteInputTokens += usage.cacheWriteInputTokens;
    }
  }
}

export const piParser: AgentTranscriptParser = {
  parseTranscript(raw, ctx) {
    const { records, errors } = parseJsonlRecords(raw);
    const completed = messages(records);
    // Match longer names first when a failed call has no result details.
    const servers = [...(ctx?.mcpServerNames ?? [])].sort(
      (a, b) => b.length - a.length
    );
    // Native Pi omits structured results from the later message_end event.
    const nativeResults = new Map<string, Message>();
    for (const record of records) {
      if (
        record.type === 'tool_execution_end' &&
        typeof record.toolCallId === 'string' &&
        isRecord(record.result) &&
        isRecord(record.result.structuredContent)
      ) {
        nativeResults.set(record.toolCallId, record.result.structuredContent);
      }
    }
    const details = new Map<string, unknown>();
    for (const message of completed) {
      if (
        message.role === 'toolResult' &&
        typeof message.toolCallId === 'string'
      )
        details.set(message.toolCallId, message.details);
    }
    const events: TranscriptEvent[] = [];
    const summary: NonNullable<ParsedTranscript['summary']> = { stepCount: 0 };
    const totals = new Map<string, RequestUsage>();
    for (const [index, message] of completed.entries()) {
      const { role, content, timestamp, toolName, toolCallId } = message;
      const parts = Array.isArray(content) ? content.filter(isRecord) : [];
      const date =
        typeof timestamp === 'number' ? new Date(timestamp) : undefined;
      const base = {
        raw: message,
        timestamp:
          date && Number.isFinite(date.getTime())
            ? date.toISOString()
            : undefined,
      };
      if (
        role === 'toolResult' &&
        typeof toolName === 'string' &&
        typeof toolCallId === 'string'
      ) {
        const { details } = message;
        const body =
          isRecord(details) && typeof details.server === 'string'
            ? (details.mcpResult ?? nativeResults.get(toolCallId))
            : undefined;
        const success =
          message.isError !== true &&
          !(isRecord(body) && body.isError === true);
        const modelOutput = text(parts) || (success ? '' : 'Tool call failed');
        events.push({
          ...base,
          type: 'tool_result',
          tool: {
            id: toolCallId,
            name: normalizeToolName(toolName, piTools),
            originalName: toolName,
            result: body ?? modelOutput,
            modelOutput,
            success,
          },
        });
        continue;
      }
      if (role === 'user') {
        if (base.timestamp) summary.promptAt ??= Date.parse(base.timestamp);
        // The uploader already seeds the history with the CLI prompt.
        continue;
      }
      if (role !== 'assistant') continue;
      const request = {
        ...base,
        requestId:
          typeof message.responseId === 'string' && message.responseId
            ? message.responseId
            : `pi-${index}`,
        usage: usageOf(message),
      };
      summary.stepCount++;
      if (typeof message.stopReason === 'string')
        summary.stoppedReason = message.stopReason;
      addUsage(totals, message, request.usage);
      events.push({ ...request, type: 'message', role, content: text(parts) });
      for (const part of parts) {
        if (part.type === 'thinking' && typeof part.thinking === 'string') {
          events.push({ ...base, type: 'thinking', content: part.thinking });
        }
        if (
          part.type !== 'toolCall' ||
          typeof part.id !== 'string' ||
          typeof part.name !== 'string'
        )
          continue;
        const args = isRecord(part.arguments) ? part.arguments : {};
        const call = identify(part.name, details.get(part.id), servers);
        const fields =
          call.kind === 'mcp'
            ? {}
            : extractArgs(args, {
                path: ['path'],
                command: ['command'],
                url: ['url'],
              });
        events.push({
          ...request,
          type: 'tool_call',
          tool: {
            id: part.id,
            call,
            args,
            originalName: part.name,
            name:
              call.kind === 'mcp'
                ? 'tool_use'
                : normalizeToolName(part.name, piTools),
            ...fields,
            loadedSkills: extractLoadedSkillsFromText(
              fields.path ?? fields.command ?? ''
            ),
          },
        });
      }
      if (typeof message.errorMessage === 'string')
        events.push({ ...base, type: 'error', content: message.errorMessage });
    }
    if (totals.size)
      summary.usage = Array.from(totals, ([model, usage]) => ({
        model,
        ...usage,
      }));
    return { events, errors, summary };
  },
};
