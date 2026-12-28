import { describe, expect, it } from 'vitest';
import { messageUsage, piParser } from './parser.js';

const jsonl = (...records: unknown[]) =>
  records.map((r) => JSON.stringify(r)).join('\n');

const CALL_ID = 'call_63b5|fc_0fb5';
const MCP_NAME = 'mcp__supabase_mcp__show_issues';
const TEXT = [{ type: 'text', text: 'Opened the issues view. 1 issue found.' }];

/** Trimmed from a real `pi --mode json` run (built-in MCP, server `supabase-mcp`). */
const BUILTIN_MCP = jsonl(
  {
    type: 'session',
    version: 3,
    id: '01a2',
    timestamp: '2026-12-03T18:26:10.613Z',
  },
  {
    type: 'message_end',
    message: {
      role: 'user',
      content: [{ type: 'text', text: 'Show me the security issues.' }],
      timestamp: 1796322370993,
    },
  },
  {
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [
        {
          type: 'toolCall',
          id: CALL_ID,
          name: MCP_NAME,
          arguments: { type: 'security' },
        },
      ],
      provider: 'openai',
      model: 'gpt-6-luna',
      usage: {
        input: 3,
        output: 27,
        cacheRead: 0,
        cacheWrite: 3483,
        reasoning: 0,
        totalTokens: 3513,
      },
      stopReason: 'toolUse',
      timestamp: 1796322371024,
    },
  },
  {
    type: 'tool_execution_start',
    toolCallId: CALL_ID,
    toolName: MCP_NAME,
    args: { type: 'security' },
  },
  {
    type: 'tool_execution_end',
    toolCallId: CALL_ID,
    toolName: MCP_NAME,
    result: {
      content: TEXT,
      details: { server: 'supabase-mcp', tool: 'show_issues' },
      structuredContent: { content: TEXT },
    },
    isError: false,
  },
  {
    type: 'message_end',
    message: {
      role: 'toolResult',
      toolCallId: CALL_ID,
      toolName: MCP_NAME,
      content: TEXT,
      details: { server: 'supabase-mcp', tool: 'show_issues' },
      isError: false,
      timestamp: 1796322373017,
    },
  },
  {
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: 'There is **1 security issue**.' }],
      provider: 'openai',
      model: 'gpt-6-luna',
      responseId: 'resp_2',
      usage: {
        input: 3,
        output: 20,
        cacheRead: 3483,
        cacheWrite: 57,
        reasoning: 0,
        totalTokens: 3563,
      },
      stopReason: 'stop',
      timestamp: 1796322373019,
    },
  },
  { type: 'agent_settled', aborted: false }
);

function toolPair(
  id: string,
  name: string,
  args: Record<string, unknown>,
  result: Record<string, unknown>,
  isError = false
) {
  return [
    {
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [{ type: 'toolCall', id, name, arguments: args }],
        stopReason: 'toolUse',
        timestamp: 1,
      },
    },
    {
      type: 'tool_execution_end',
      toolCallId: id,
      toolName: name,
      result,
      isError,
    },
    {
      type: 'message_end',
      message: {
        role: 'toolResult',
        toolCallId: id,
        toolName: name,
        content: result.content,
        details: result.details,
        isError,
        timestamp: 2,
      },
    },
  ];
}

describe('piParser', () => {
  it('parses a built-in MCP call, its result, and the final answer', () => {
    const { events, errors } = piParser.parseTranscript(BUILTIN_MCP, {
      mcpServerNames: ['supabase-mcp'],
    });
    expect(errors).toEqual([]);
    expect(events.map((e) => e.type)).toEqual([
      'message',
      'tool_call',
      'tool_result',
      'message',
    ]);
    const [prompt, call, result, answer] = events;
    expect(prompt).toMatchObject({
      role: 'user',
      content: 'Show me the security issues.',
    });
    expect(call.timestamp).toBe(new Date(1796322371024).toISOString());
    expect(call.usage).toEqual({
      inputTokens: 3486,
      cacheReadInputTokens: 0,
      cacheWriteInputTokens: 3483,
      outputTokens: 27,
    });
    expect(call.tool).toMatchObject({
      name: 'tool_use',
      originalName: MCP_NAME,
      id: CALL_ID,
      call: { kind: 'mcp', server: 'supabase-mcp', toolName: 'show_issues' },
      args: { type: 'security' },
    });
    expect(result.tool).toMatchObject({
      id: CALL_ID,
      success: true,
      result: { content: TEXT },
    });
    expect(answer).toMatchObject({
      role: 'assistant',
      content: 'There is **1 security issue**.',
      requestId: 'resp_2',
    });
  });

  it.each([
    ['built-in MCP', MCP_NAME, undefined],
    // Error results carry the server but not the tool.
    [
      'pi-mcp-adapter',
      'mcp__supabase-mcp_show_issues',
      { error: 'tool_error', server: 'supabase-mcp' },
    ],
  ])(
    'attributes %s calls by tool name when details lack the tool',
    (_, name, details) => {
      const raw = jsonl(
        ...toolPair('c1', name, {}, { content: TEXT, details })
      );
      const [call] = piParser.parseTranscript(raw, {
        mcpServerNames: ['supabase', 'supabase-mcp'],
      }).events;
      expect(call.tool?.call).toEqual({
        kind: 'mcp',
        server: 'supabase-mcp',
        toolName: 'show_issues',
      });
    }
  );

  it.each([
    ['a longer configured prefix', 'mcp__foo_docs_lookup', 'docs_lookup'],
    // Long adapter names are truncated, so the tool part can't be recovered.
    ['a truncated name', 'mcp__fo', 'mcp__fo'],
  ])('keeps the result server over %s', (_, name, toolName) => {
    const raw = jsonl(
      ...toolPair(
        'c1',
        name,
        {},
        { content: TEXT, details: { error: 'tool_error', server: 'foo' } }
      )
    );
    const [call] = piParser.parseTranscript(raw, {
      mcpServerNames: ['foo', 'foo_docs'],
    }).events;
    expect(call.tool?.call).toEqual({ kind: 'mcp', server: 'foo', toolName });
  });

  it('keeps the raw CallToolResult (with _meta) from an adapter result', () => {
    const mcpResult = {
      _meta: { 'supabase.com/view': { marker: 'UI_ONLY_MARKER' } },
      content: TEXT,
    };
    const raw = jsonl(
      ...toolPair(
        'c1',
        MCP_NAME,
        { type: 'security' },
        {
          content: TEXT,
          details: { server: 'supabase-mcp', tool: 'show_issues', mcpResult },
        }
      )
    );
    const [, result] = piParser.parseTranscript(raw).events;
    expect(result.tool?.result).toEqual(mcpResult);
  });

  it('marks an isError tool result as failed', () => {
    const raw = jsonl(
      ...toolPair(
        'c1',
        'bash',
        { command: 'false' },
        { content: [{ type: 'text', text: 'exit 1' }] },
        true
      )
    );
    const [, result] = piParser.parseTranscript(raw).events;
    expect(result.tool).toMatchObject({ name: 'shell', success: false });
  });

  it('extracts built-in tool args and skill loads', () => {
    const raw = jsonl(
      ...toolPair('c1', 'bash', { command: 'ls -la' }, { content: [] }),
      ...toolPair(
        'c2',
        'read',
        { path: '/w/.agents/skills/supabase/SKILL.md' },
        { content: [] }
      )
    );
    const calls = piParser
      .parseTranscript(raw)
      .events.filter((e) => e.type === 'tool_call');
    expect(calls[0].tool).toMatchObject({
      name: 'shell',
      command: 'ls -la',
      call: { kind: 'other', toolName: 'bash' },
    });
    expect(calls[1].tool).toMatchObject({
      name: 'file_read',
      path: '/w/.agents/skills/supabase/SKILL.md',
      loadedSkills: ['supabase'],
    });
  });

  it('emits thinking and an error for a failed request', () => {
    const raw = jsonl({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [{ type: 'thinking', thinking: 'Hmm.' }],
        stopReason: 'error',
        errorMessage: 'rate limited',
        timestamp: 1,
      },
    });
    const { events } = piParser.parseTranscript(raw);
    expect(events.map((e) => [e.type, e.content])).toEqual([
      ['thinking', 'Hmm.'],
      ['error', 'rate limited'],
    ]);
  });

  it('messageUsage folds cache into input and ignores non-assistant records', () => {
    expect(
      messageUsage({
        type: 'message_end',
        message: {
          role: 'assistant',
          usage: { input: 3, output: 20, cacheRead: 3483, cacheWrite: 57 },
        },
      })
    ).toEqual({
      inputTokens: 3543,
      cacheReadInputTokens: 3483,
      cacheWriteInputTokens: 57,
      outputTokens: 20,
    });
    expect(
      messageUsage({ type: 'message_end', message: { role: 'user' } })
    ).toBeUndefined();
  });
});
