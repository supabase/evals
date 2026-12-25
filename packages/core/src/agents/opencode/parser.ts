/**
 * OpenCode transcript parser — for `opencode run --format json` (CLI ≥ 1.15).
 *
 * The stream is newline-delimited event records, each `{ type, timestamp,
 * sessionID, part }`:
 *   {"type":"step_start","part":{"type":"step-start"}}
 *   {"type":"text","part":{"type":"text","text":"…"}}
 *   {"type":"tool_use","part":{"type":"tool","tool":"bash","callID":"…",
 *      "state":{"status":"completed","input":{…},"output":"…",
 *               "metadata":{"exit":0}}}}
 *   {"type":"reasoning","part":{"type":"reasoning","text":"…"}}
 *   {"type":"error","error":{"name":"UnknownError","data":{"message":"…"}}}
 *   {"type":"step_finish","part":{"type":"step-finish","reason":"stop","tokens":{…}}}
 *
 * A `tool_use` record is self-contained (input + output + status), so it yields
 * a paired tool_call + tool_result correlated by `part.callID`. A `step_finish`
 * gives its step's events their usage, or an empty message when the step had
 * no other parts. The runner reads the last one's reason for the stop reason.
 *
 * Adapted from `@supabase/agent-evals` (packages/agent-eval/src/parsers).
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
  type ExtractedArgs,
} from '../../parsers/shared/extract.js';

/**
 * opencode registers MCP tools as `sanitize(server) + "_" + sanitize(tool)`
 * (opencode `packages/opencode/src/mcp/catalog.ts` @ v1.18.5), where
 * `sanitize` replaces any char outside `[A-Za-z0-9_-]` with `_`. The join is a
 * single `_` and both halves can contain `_`, so the split point is only
 * recoverable by matching a known server name — which the harness supplies via
 * `ParseContext.mcpServerNames`. Mirror opencode's `sanitize` so our prefix
 * matches the one it built.
 */
const sanitizeServer = (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, '_');

function mcpToolCall(originalName: string, mcpServerNames: string[]): ToolCall {
  // Longest sanitized prefix first, so a server whose name is a prefix of
  // another doesn't shadow the more specific match.
  const byLongestPrefix = [...mcpServerNames].sort(
    (a, b) => sanitizeServer(b).length - sanitizeServer(a).length
  );
  for (const server of byLongestPrefix) {
    const prefix = `${sanitizeServer(server)}_`;
    if (originalName.startsWith(prefix)) {
      return {
        kind: 'mcp',
        server,
        toolName: originalName.slice(prefix.length),
      };
    }
  }
  // Unmapped and unattributable: a custom tool, or an MCP server we weren't
  // told about. Can't claim a server, so it's `other`.
  return { kind: 'other', toolName: originalName };
}

/**
 * opencode's tool names → canonical names. opencode uses lowercase built-in tool
 * names. Owned here, not in shared. MCP tools arrive under their server name and
 * fall through to `tool_use`.
 */
const OPENCODE_TOOLS: AgentToolMap = {
  caseInsensitive: true,
  tools: {
    read: 'file_read',
    write: 'file_write',
    edit: 'file_edit',
    multiedit: 'file_edit',
    patch: 'file_edit',
    apply_patch: 'file_edit',
    bash: 'shell',
    shell: 'shell',
    webfetch: 'web_fetch',
    websearch: 'web_search',
    codesearch: 'grep',
    glob: 'glob',
    grep: 'grep',
    list: 'list_dir',
    ls: 'list_dir',
    task: 'agent_task',
    todowrite: 'agent_task',
    skill: 'tool_use',
  },
};

/**
 * opencode tool args → normalized fields. `bash` carries the command in
 * `command` (and an optional `workdir`); file tools the path in `filePath` (or
 * `path`); `webfetch` the URL in `url`. The shared extractor reads whichever
 * keys this map names.
 */
const OPENCODE_ARG_FIELDS: ArgFieldMap = {
  path: ['filePath', 'file_path', 'path'],
  command: ['command'],
  url: ['url'],
  cwd: ['workdir'],
};

/**
 * A `step_finish` record's tokens as `ModelUsage` fields. opencode keeps cache
 * out of `input` and reasoning out of `output`.
 * https://github.com/anomalyco/opencode/blob/dev/packages/opencode/src/acp/usage.ts
 */
export function stepUsage(
  record: Record<string, unknown>
): RequestUsage | undefined {
  if (record.type !== 'step_finish' || !isRecord(record.part)) return undefined;
  const tokens = record.part.tokens;
  if (!isRecord(tokens)) return undefined;
  const cache = isRecord(tokens.cache) ? tokens.cache : undefined;
  const cacheRead = Number(cache?.read) || 0;
  const cacheWrite = Number(cache?.write) || 0;
  return {
    inputTokens: (Number(tokens.input) || 0) + cacheRead + cacheWrite,
    cacheReadInputTokens: cacheRead,
    cacheWriteInputTokens: cacheWrite,
    outputTokens:
      (Number(tokens.output) || 0) + (Number(tokens.reasoning) || 0),
  };
}

/** Epoch-ms (or pass-through ISO) → ISO string. */
function toISO(value: unknown): string | undefined {
  if (typeof value === 'number') return new Date(value).toISOString();
  if (typeof value === 'string') return value;
  return undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Whether a completed tool call succeeded: shell keys off its exit code. */
function toolSuccess(
  canonical: string,
  status: string | undefined,
  metadata: Record<string, unknown> | undefined
): boolean | undefined {
  if (status === undefined) return undefined;
  if (status !== 'completed') return false;
  if (canonical === 'shell') {
    const exit = metadata?.exit;
    return typeof exit === 'number' ? exit === 0 : true;
  }
  return true;
}

function partToEvents(
  type: string,
  part: Record<string, unknown>,
  timestamp: string | undefined,
  raw: unknown,
  mcpServerNames: string[]
): TranscriptEvent[] {
  switch (type) {
    case 'text': {
      const text = str(part.text);
      return text
        ? [
            {
              timestamp,
              requestId: str(part.messageID),
              type: 'message',
              role: 'assistant',
              content: text,
              raw,
            },
          ]
        : [];
    }
    case 'reasoning': {
      const text = str(part.text);
      return text ? [{ timestamp, type: 'thinking', content: text, raw }] : [];
    }
    case 'tool_use': {
      const originalName = str(part.tool) ?? 'unknown';
      const id = str(part.callID);
      const state = isRecord(part.state) ? part.state : {};
      const args = isRecord(state.input) ? state.input : {};
      const status = str(state.status);
      const metadata = isRecord(state.metadata) ? state.metadata : undefined;
      // The record lands when the call settles, so its own time is the end.
      const time = isRecord(state.time) ? state.time : undefined;
      // The builtin tool set is fully enumerated in OPENCODE_TOOLS, so any
      // unmapped name is an MCP/custom tool (`<server>_<tool>`). Builtins are
      // `other`; unmapped names are attributed to a configured MCP server by
      // prefix (see mcpToolCall).
      const mapped = normalizeToolName(originalName, OPENCODE_TOOLS);
      const isBuiltin = mapped !== 'unknown';
      const name = isBuiltin ? mapped : 'tool_use';
      const call: ToolCall = isBuiltin
        ? { kind: 'other', toolName: originalName }
        : mcpToolCall(originalName, mcpServerNames);
      const normalized: ExtractedArgs = extractArgs(args, OPENCODE_ARG_FIELDS);

      const tool: NonNullable<TranscriptEvent['tool']> = {
        name,
        originalName,
        call,
        id,
        args,
      };
      if (normalized.path) tool.path = normalized.path;
      if (normalized.command) tool.command = normalized.command;
      if (normalized.url) tool.url = normalized.url;
      if (normalized.cwd) tool.cwd = normalized.cwd;
      const loadedSkills = loadedSkillsFromOpencodeCall(tool);
      if (loadedSkills.length > 0) tool.loadedSkills = loadedSkills;

      const events: TranscriptEvent[] = [
        {
          timestamp: toISO(time?.start) ?? timestamp,
          requestId: str(part.messageID),
          type: 'tool_call',
          tool,
          raw,
        },
      ];
      // The result is in the same record; emit it only once the call completed.
      if (status && status !== 'running' && status !== 'pending') {
        events.push({
          timestamp: toISO(time?.end) ?? timestamp,
          type: 'tool_result',
          tool: {
            name,
            originalName,
            id,
            result:
              state.output ??
              (typeof state.error === 'string' || isRecord(state.error)
                ? state.error
                : undefined),
            success: toolSuccess(name, status, metadata),
          },
          raw: state,
        });
      }
      return events;
    }
    default:
      return [];
  }
}

/**
 * Identifies opencode skill loads. opencode's native `skill` tool carries the
 * skill name in its args; skills read manually surface as `skills/<name>/
 * SKILL.md` in a file path or shell command.
 */
function loadedSkillsFromOpencodeCall(
  tool: NonNullable<TranscriptEvent['tool']>
): string[] {
  if (tool.originalName.toLowerCase() === 'skill') {
    const name = tool.args?.name ?? tool.args?.skill;
    if (typeof name === 'string') return [name];
  }
  if (tool.path) return extractLoadedSkillsFromText(tool.path);
  if (tool.command) return extractLoadedSkillsFromText(tool.command);
  return [];
}

function recordToEvents(
  data: Record<string, unknown>,
  mcpServerNames: string[]
): TranscriptEvent[] {
  const type = str(data.type);
  if (!type) return [];
  const timestamp = toISO(data.timestamp);

  if (type === 'error') {
    const error = isRecord(data.error) ? data.error : undefined;
    const errorData = isRecord(error?.data) ? error.data : undefined;
    // Error union is keyed by `name`; message (when present) is nested under
    // `data.message`: https://github.com/sst/opencode/blob/v1.18.5/packages/sdk/js/src/v2/gen/types.gen.ts#L264-L298
    const name = str(error?.name);
    const detail = str(errorData?.message);
    const message =
      name && detail
        ? `${name}: ${detail}`
        : (detail ?? name ?? JSON.stringify(data));
    return [{ timestamp, type: 'error', content: message, raw: data }];
  }
  // step_start / step_finish carry no transcript content (tokens + finish reason
  // only; the runner reads the terminal step_finish reason for the stop reason).
  if (type === 'step_start' || type === 'step_finish') return [];

  const part = isRecord(data.part) ? data.part : undefined;
  if (!part) return [];
  return partToEvents(type, part, timestamp, data, mcpServerNames);
}

export const opencodeParser: AgentTranscriptParser = {
  parseTranscript(raw: string, ctx?: ParseContext): ParsedTranscript {
    const { records, errors } = parseJsonlRecords(raw);
    const mcpServerNames = ctx?.mcpServerNames ?? [];
    const events: TranscriptEvent[] = [];
    const usageByMessage = new Map<string, RequestUsage>();
    for (const record of records) {
      const part = isRecord(record.part) ? record.part : undefined;
      const messageId = str(part?.messageID);
      const usage = stepUsage(record);
      if (messageId && usage) {
        usageByMessage.set(messageId, usage);
        // A step that emitted no text or tool part still gets an LLM span.
        if (!events.some((e) => e.requestId === messageId)) {
          events.push({
            timestamp: toISO(record.timestamp),
            requestId: messageId,
            type: 'message',
            role: 'assistant',
            content: '',
          });
        }
      }
      try {
        events.push(...recordToEvents(record, mcpServerNames));
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e));
      }
    }
    for (const event of events) {
      const usage = event.requestId && usageByMessage.get(event.requestId);
      if (usage) event.usage = usage;
    }
    return { events, errors };
  },
};
