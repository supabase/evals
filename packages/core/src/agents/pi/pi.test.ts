import type { JsonAgentSessionEvent } from '@earendil-works/pi-coding-agent';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { adaptTranscript } from '../../parsers/adapt.js';
import { createParser } from '../registry.js';
import type { AgentSandbox } from '../types.js';
import { piAgent } from './index.js';

const model = 'openai/gpt-6-luna';
const server = 'supabase-mcp';
const parser = createParser('pi');

type MessageEnd = Extract<JsonAgentSessionEvent, { type: 'message_end' }>;
type Assistant = Extract<MessageEnd['message'], { role: 'assistant' }>;
type ToolResult = Extract<MessageEnd['message'], { role: 'toolResult' }>;

function transcript(...messages: MessageEnd['message'][]) {
  return messages
    .map((message) =>
      JSON.stringify({ type: 'message_end', message } satisfies MessageEnd)
    )
    .join('\n');
}

function assistant(
  content: Assistant['content'],
  stopReason: Assistant['stopReason'] = 'stop'
): Assistant {
  return {
    role: 'assistant',
    api: 'openai-responses',
    timestamp: 101,
    model: 'gpt-6-luna',
    provider: 'openai',
    content,
    stopReason,
    usage: {
      input: 5,
      output: 8,
      cacheRead: 11,
      cacheWrite: 3,
      totalTokens: 27,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}

describe('Pi transcripts', () => {
  it('pairs parallel calls without leaking app metadata', () => {
    const name = 'mcp__supabase-mcp_show_issues';
    const mcpResult = {
      content: [
        { type: 'text', text: 'Opened' },
      ] satisfies ToolResult['content'],
      _meta: { page: { items: [1] } },
    };
    const raw = transcript(
      { role: 'user', timestamp: 100, content: 'Show issues' },
      assistant(
        [
          { type: 'thinking', thinking: 'Check first' },
          { type: 'toolCall', id: 'a', name, arguments: { type: 'all' } },
          {
            type: 'toolCall',
            id: 'b',
            name: 'read',
            arguments: { path: '.agents/skills/supabase/SKILL.md' },
          },
        ],
        'toolUse'
      ),
      {
        role: 'toolResult',
        timestamp: 102,
        isError: false,
        toolCallId: 'b',
        toolName: 'read',
        content: [{ type: 'text', text: 'instructions' }],
      },
      {
        role: 'toolResult',
        timestamp: 102,
        isError: false,
        toolCallId: 'a',
        toolName: name,
        content: mcpResult.content,
        details: { server, tool: 'show_issues', mcpResult },
      },
      { ...assistant([{ type: 'text', text: 'Done' }]), responseId: 'resp_2' }
    );
    const { events, summary } = parser.parseTranscript(raw);
    const {
      toolCalls,
      agentReport,
      transcript: parts,
    } = adaptTranscript(events);
    expect(parts).toContainEqual(
      expect.objectContaining({ name: 'show_issues', output: 'Opened' })
    );
    expect(parts.at(-1)).toMatchObject({ requestId: 'resp_2' });
    expect(agentReport).toBe('Done');
    expect(events.some((event) => event.role === 'user')).toBe(false);
    expect(toolCalls).toMatchObject([
      {
        tool: { kind: 'mcp', server, toolName: 'show_issues' },
        body: { type: 'all' },
        result: mcpResult,
      },
      { name: 'file_read', loadedSkills: ['supabase'], result: 'instructions' },
    ]);
    expect(summary).toEqual({
      promptAt: 100,
      stepCount: 2,
      stoppedReason: 'stop',
      usage: [
        {
          model,
          inputTokens: 38,
          outputTokens: 16,
          cacheReadInputTokens: 22,
          cacheWriteInputTokens: 6,
        },
      ],
    });
    expect(
      events.filter((e) => e.type === 'tool_call').map((e) => e.requestId)
    ).toEqual(['pi-1', 'pi-1']);
  });

  it('keeps native MCP data for scorers when Pi shortens the displayed text', () => {
    const name = 'mcp__supabase_mcp__get_issues';
    const details = { server, tool: 'get_issues' };
    const content: ToolResult['content'] = [{ type: 'text', text: 'preview' }];
    const structuredContent = {
      content: [{ type: 'text', text: 'full result' }],
      structuredContent: { count: 42 },
    };
    const raw = [
      transcript(
        assistant(
          [{ type: 'toolCall', id: 'a', name, arguments: {} }],
          'toolUse'
        )
      ),
      JSON.stringify({
        type: 'tool_execution_end',
        toolCallId: 'a',
        toolName: name,
        result: { content, details, structuredContent },
        isError: false,
      } satisfies JsonAgentSessionEvent),
      transcript({
        role: 'toolResult',
        timestamp: 102,
        toolCallId: 'a',
        toolName: name,
        details,
        content,
        isError: false,
      }),
    ].join('\n');
    const { events } = parser.parseTranscript(raw);
    const adapted = adaptTranscript(events);
    expect(adapted.toolCalls).toMatchObject([
      {
        tool: { kind: 'mcp', server, toolName: 'get_issues' },
        result: structuredContent,
      },
    ]);
    expect(adapted.transcript.at(-1)).toMatchObject({ output: 'preview' });
  });

  it.each(['mcp__supabase_mcp__get_issues', 'mcp__supabase-mcp_get_issues'])(
    'attributes failed %s without details',
    (name) => {
      const raw = transcript(
        assistant(
          [{ type: 'toolCall', id: 'a', name, arguments: {} }],
          'toolUse'
        ),
        {
          role: 'toolResult',
          timestamp: 102,
          toolCallId: 'a',
          toolName: name,
          isError: true,
          content: [{ type: 'text', text: 'denied' }],
        }
      );
      const parsed = parser.parseTranscript(raw, {
        mcpServerNames: ['supabase', server],
      });
      expect(adaptTranscript(parsed.events).toolCalls[0]).toMatchObject({
        tool: { kind: 'mcp', server, toolName: 'get_issues' },
        error: 'denied',
      });
    }
  );

  it('keeps empty failures visible without exposing app metadata', () => {
    const name = 'mcp__supabase-mcp_show_issues';
    const raw = transcript(
      assistant(
        [{ type: 'toolCall', id: 'a', name, arguments: {} }],
        'toolUse'
      ),
      {
        role: 'toolResult',
        timestamp: 102,
        isError: false,
        toolCallId: 'a',
        toolName: name,
        content: [],
        details: {
          server,
          tool: 'show_issues',
          mcpResult: { isError: true, _meta: { private: true } },
        },
      }
    );
    const { events } = parser.parseTranscript(raw);
    expect(adaptTranscript(events).transcript.at(-1)).toMatchObject({
      error: 'Tool call failed',
    });
  });

  it('ignores streaming deltas and surfaces provider errors', () => {
    const raw = [
      JSON.stringify({
        type: 'message_update',
        usage: assistant([]).usage,
        assistantMessageEvent: {
          type: 'text_delta',
          contentIndex: 0,
          delta: 'partial',
        },
      } satisfies JsonAgentSessionEvent),
      transcript({ ...assistant([], 'error'), errorMessage: 'rate limited' }),
    ].join('\n');
    const { events, summary } = parser.parseTranscript(raw);
    expect(summary?.stepCount).toBe(1);
    expect(events.at(-1)).toMatchObject({
      type: 'error',
      content: 'rate limited',
    });
  });
});

const remote = {
  url: 'https://example.com/mcp',
  headers: { Authorization: 'Bearer test' },
};
const success = { ok: true, exitCode: 0, stdout: '', stderr: '' };

function runPi(
  options: Parameters<typeof piAgent>[0],
  respond: (cmd: string) => typeof success
) {
  vi.stubEnv('OPENAI_API_KEY', 'openai-key');
  vi.stubEnv('ANTHROPIC_API_KEY', 'anthropic-key');
  const exec = vi.fn<AgentSandbox['exec']>(async (cmd) => respond(cmd));
  const result = piAgent(options).run({
    sandbox: {
      workspace: '/work',
      exec,
      readFile: async () => '',
      copyToHost: async () => {},
    },
    userPrompt: 'show issues',
    systemPrompt: '',
    timeoutSec: 30,
    mcpServers: {
      local: { command: 'server', args: ['--stdio'] },
      remote: { type: 'http', ...remote },
    },
  });
  function config(file: string) {
    const write = exec.mock.calls.find(([cmd]) => cmd.endsWith('/' + file));
    const encoded = write?.[0].match(/printf %s '([^']+)'/)?.[1];
    if (!encoded) throw new Error('Missing ' + file);
    return JSON.parse(Buffer.from(encoded, 'base64').toString());
  }
  return { result, config, exec };
}

describe('Pi CLI', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('rejects unsupported providers', () => {
    expect(() => piAgent({ model: 'unknown/model' })).toThrow('Expected');
  });

  it('uses native MCP by default and preserves a model length limit', async () => {
    const { result, config, exec } = runPi({}, (cmd) =>
      cmd.includes('--mode json')
        ? { ...success, stdout: transcript(assistant([], 'length')) }
        : success
    );
    expect(await result).toMatchObject({
      stoppedReason: 'length',
      stepCount: 1,
    });
    expect(config('mcp.json')).toEqual({
      mcpServers: {
        remote: { ...remote, exposure: 'direct' },
        local: { command: 'server', args: ['--stdio'], exposure: 'direct' },
      },
    });
    const [cmd, opts] = exec.mock.calls.at(-1) ?? [];
    expect(cmd).toContain("--model 'openai/gpt-6-luna'");
    expect(cmd).not.toMatch(/--no-mcp|--thinking|pi-mcp-adapter/);
    expect(opts?.env?.OPENAI_API_KEY).toBe('openai-key');
  });

  it('uses the headless adapter and reports timeout during a tool call', async () => {
    const { result, config, exec } = runPi(
      { model: 'anthropic/claude', mcpApps: true, reasoningEffort: 'high' },
      (cmd) =>
        cmd.includes('--mode json')
          ? {
              ok: false,
              exitCode: 124,
              stderr: '',
              stdout: transcript(
                assistant(
                  [
                    {
                      type: 'toolCall',
                      id: 'a',
                      name: 'bash',
                      arguments: { command: 'ls' },
                    },
                  ],
                  'toolUse'
                )
              ),
            }
          : success
    );
    expect(await result).toMatchObject({
      stoppedReason: 'timeout',
      toolCalls: [{ name: 'shell', command: 'ls' }],
    });
    expect(config('mcp-adapter.json')).toMatchObject({
      mcpServers: {
        remote: { ...remote, directTools: true, protocolVersion: '2026-07-28' },
      },
      settings: {
        toolPrefix: 'mcp',
        directToolResultDetails: 'bounded',
        disableProxyTool: true,
        namespaceProxyTools: false,
      },
    });
    const [cmd, opts] = exec.mock.calls.at(-1) ?? [];
    expect(cmd).toContain('--no-mcp');
    expect(cmd).toContain('pi-mcp-adapter/index.ts');
    expect(cmd).toContain("--thinking 'high'");
    expect(opts?.env).toMatchObject({
      ANTHROPIC_API_KEY: 'anthropic-key',
      MCP_UI_VIEWER: 'none',
    });
  });

  it('stops before prompting when native MCP preflight fails', async () => {
    const { result, exec } = runPi({}, (cmd) =>
      cmd.includes('mcp list')
        ? { ...success, ok: false, exitCode: 1 }
        : success
    );
    await expect(result).rejects.toThrow('could not connect');
    expect(exec.mock.calls.some(([cmd]) => cmd.includes('--mode json'))).toBe(
      false
    );
  });

  it.each([
    [
      0,
      'MCP: Failed to connect to supabase-mcp: fetch failed',
      'Pi failed to load',
    ],
    [1, 'Invalid CLI arguments', 'Pi exited with code 1'],
  ])('rejects startup errors (exit %i)', async (exitCode, stderr, expected) => {
    const { result } = runPi({ mcpApps: true }, (cmd) =>
      cmd.includes('--mode json')
        ? { ok: exitCode === 0, exitCode, stderr, stdout: '' }
        : success
    );
    await expect(result).rejects.toThrow(expected);
  });
});
