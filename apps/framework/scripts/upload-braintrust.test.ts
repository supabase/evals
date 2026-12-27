import type { McpTrace } from '../harness/mcp-trace.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ciRunCreatedAt,
  ciRunUrl,
  experimentName,
  judgeMetrics,
  logTranscript,
  relatedPrLines,
  runViewUrl,
  sandboxMetrics,
  scheduleName,
  unwrapShell,
  type SpanSink,
  tokenMetrics,
  transcriptSchema,
  utcStamp,
} from './upload-braintrust.js';

describe('tokenMetrics', () => {
  it('reports cache buckets without double-counting', () => {
    expect(
      tokenMetrics([
        {
          model: 'claude-sonnet-5',
          inputTokens: 18,
          cacheReadInputTokens: 10,
          cacheWriteInputTokens: 5,
          outputTokens: 7,
        },
      ])
    ).toEqual({
      prompt_tokens: 18,
      completion_tokens: 7,
      tokens: 25,
      prompt_cached_tokens: 10,
      prompt_cache_creation_tokens: 5,
    });
  });

  it('sums models and omits zero cache metrics', () => {
    expect(
      tokenMetrics([
        {
          model: 'a',
          inputTokens: 2,
          outputTokens: 1,
          cacheReadInputTokens: 0,
          cacheWriteInputTokens: 0,
        },
        {
          model: 'b',
          inputTokens: 4,
          outputTokens: 3,
          cacheReadInputTokens: 0,
          cacheWriteInputTokens: 0,
        },
      ])
    ).toEqual({ prompt_tokens: 6, completion_tokens: 4, tokens: 10 });
  });

  it('returns no metrics without usage', () => {
    expect(tokenMetrics(undefined)).toEqual({});
  });
});

describe('sandboxMetrics', () => {
  it('maps reported usage and omits what is missing', () => {
    expect(
      sandboxMetrics({
        activeCpuDurationMs: 271497,
        duration: 278288,
        memory: 8192,
        networkTransfer: { ingress: 2057723077, egress: 13804285 },
      })
    ).toEqual({
      sandbox_active_cpu_ms: 271497,
      sandbox_duration_ms: 278288,
      sandbox_memory_mb: 8192,
      sandbox_egress_bytes: 13804285,
      sandbox_ingress_bytes: 2057723077,
    });
    expect(sandboxMetrics({ memory: 8192 })).toEqual({
      sandbox_memory_mb: 8192,
    });
    expect(sandboxMetrics(undefined)).toEqual({});
  });
});

describe('experimentName', () => {
  it('appends the short sha and stamp', () => {
    expect(
      experimentName('grok-4.6', 'benchmark', 'aefa8348abc', '20260923T1339Z')
    ).toBe('benchmark-grok-4.6@aefa834-20260923T1339Z');
  });

  it('omits the sha outside a git checkout', () => {
    expect(
      experimentName('grok-4.6', 'benchmark', undefined, '20260923T1339Z')
    ).toBe('benchmark-grok-4.6-20260923T1339Z');
  });
});

describe('utcStamp', () => {
  it('formats to minute precision', () => {
    expect(utcStamp(new Date('2026-09-23T13:39:07.123Z'))).toBe(
      '20260923T1339Z'
    );
  });
});

describe('relatedPrLines', () => {
  it('lists related PRs or none', () => {
    expect(
      relatedPrLines([
        'https://github.com/supabase/evals/pull/386',
        'https://github.com/supabase/evals/pull/384',
      ])
    ).toEqual([
      '**Related PRs:**',
      '',
      '- [#386](https://github.com/supabase/evals/pull/386)',
      '- [#384](https://github.com/supabase/evals/pull/384)',
      '',
    ]);
    expect(relatedPrLines([])).toEqual(['**Related PRs:** (none)', '']);
  });
});

describe('ciRunUrl', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('links the CI run when a run ID is present', () => {
    vi.stubEnv('GITHUB_SERVER_URL', 'https://github.com');
    vi.stubEnv('GITHUB_REPOSITORY', 'supabase/evals');
    vi.stubEnv('GITHUB_RUN_ID', '123');
    expect(ciRunUrl()).toEqual({
      ci_run_url: 'https://github.com/supabase/evals/actions/runs/123',
    });
    vi.stubEnv('GITHUB_RUN_ID', '');
    expect(ciRunUrl()).toEqual({});
  });
});

describe('scheduleName', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('reports the dispatching schedule when set', () => {
    vi.stubEnv('EVAL_SCHEDULE_NAME', ' weekly ');
    expect(scheduleName()).toEqual({ schedule_name: 'weekly' });
  });

  it('is omitted when unset, empty, or whitespace', () => {
    vi.stubEnv('EVAL_SCHEDULE_NAME', '');
    expect(scheduleName()).toEqual({});
    vi.stubEnv('EVAL_SCHEDULE_NAME', '  ');
    expect(scheduleName()).toEqual({});
    vi.stubEnv('EVAL_SCHEDULE_NAME', undefined);
    expect(scheduleName()).toEqual({});
  });
});

describe('ciRunCreatedAt', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('reports the workflow run creation time when set', () => {
    vi.stubEnv('EVAL_CI_RUN_CREATED_AT', ' 2026-12-15T04:20:31Z ');
    expect(ciRunCreatedAt()).toEqual({
      ci_run_created_at: '2026-12-15T04:20:31Z',
    });
  });

  it('rejects a value that is not a timestamp', () => {
    vi.stubEnv('EVAL_CI_RUN_CREATED_AT', 'yesterday');
    expect(() => ciRunCreatedAt()).toThrow('yesterday');
  });

  it('rejects a date that parses but is not ISO 8601', () => {
    vi.stubEnv('EVAL_CI_RUN_CREATED_AT', '12/15/2026');
    expect(() => ciRunCreatedAt()).toThrow('12/15/2026');
  });

  it('is omitted when unset, empty, or whitespace', () => {
    vi.stubEnv('EVAL_CI_RUN_CREATED_AT', '  ');
    expect(ciRunCreatedAt()).toEqual({});
    vi.stubEnv('EVAL_CI_RUN_CREATED_AT', undefined);
    expect(ciRunCreatedAt()).toEqual({});
  });
});

describe('runViewUrl', () => {
  it('filters the experiments list by run id', () => {
    const url = runViewUrl(
      'https://www.braintrust.dev/app/my-org/p/MyProject/experiments/my-experiment',
      'my-run-id'
    );
    const { pathname, searchParams } = new URL(url);
    expect(pathname).toBe('/app/my-org/p/MyProject/experiments');
    const [filter] = JSON.parse(searchParams.get('search') ?? '').filter;
    expect(decodeURIComponent(filter.text)).toBe(
      'metadata.run_id = "my-run-id"'
    );
  });
});

interface RecordedSpan {
  type?: string;
  name?: string;
  start?: number;
  end?: number;
  metrics?: unknown;
  metadata?: unknown;
  error?: unknown;
  input?: unknown;
  output?: unknown;
  children: RecordedSpan[];
}

function recorder(node: RecordedSpan): SpanSink {
  return {
    startSpan(args) {
      const child: RecordedSpan = {
        name: args?.name,
        type: args?.type,
        start: args?.startTime,
        children: [],
      };
      node.children.push(child);
      return recorder(child);
    },
    log(event) {
      if (event.metadata && 'mcp.method.name' in event.metadata) {
        node.input = event.input;
        node.output = event.output;
        node.error = event.error;
        node.metadata = event.metadata;
      }
      if (node.type === 'llm' && event.input !== undefined)
        node.input = event.input;
      if (event.metrics) node.metrics = event.metrics;
    },
    end(args) {
      node.end = args?.endTime;
    },
  };
}

describe('logTranscript', () => {
  it('records advertised tools and flags failed MCP calls', () => {
    const root: RecordedSpan = { children: [] };
    type Exchange = McpTrace[number];
    const request: Exchange['request'] = {
      jsonrpc: '2.0',
      method: 'tools/list',
      id: 1,
    };
    const response: Exchange['response'] = {
      jsonrpc: '2.0',
      id: 1,
      result: { tools: [{ name: 'get_cost' }, { name: 'create_project' }] },
    };
    const call = {
      ...request,
      method: 'tools/call',
      id: 2,
      params: { name: 'get_cost' },
    };
    const result = {
      ...response,
      id: 2,
      result: {
        isError: true,
        structuredContent: { error: 'Error: Unknown region\n    at get_cost' },
        content: [{ type: 'text', text: 'Unable to calculate cost' }],
      },
    };
    const ping = { ...request, method: 'ping', id: 3 };
    const client = { server: 'supabase-mcp', from: 'client' } satisfies Pick<
      Exchange,
      'server' | 'from'
    >;
    logTranscript(recorder(root), {
      prompt: 'go',
      agentReport: 'done',
      checks: [],
      judgeCalls: [],
      passed: true,
      modelId: 'm',
      toolLabels: [],
      transcript: [
        { type: 'message', role: 'assistant', content: 'done', requestId: '0' },
      ],
      mcpTrace: [
        { ...client, start: 1000, end: 1100, request, response },
        { ...client, start: 1200, end: 1400, request: call, response: result },
        { ...client, start: 1400, end: 1400, request: ping },
      ],
    });
    const [execution, score] = root.children;
    const [group, task] = execution.children;
    const bounds = { start: 1, end: 1.4 };
    expect(execution).toMatchObject({
      name: 'execution',
      type: 'function',
      ...bounds,
    });
    expect(score.name).toBe('passed');
    expect(group).toMatchObject({
      name: 'MCP (supabase)',
      type: 'task',
      ...bounds,
    });
    expect(
      group.children.map(({ name, type, start, end }) => [
        name,
        type,
        start,
        end,
      ])
    ).toEqual([
      ['tools/list', 'function', 1, 1.1],
      ['tools/call get_cost', 'tool', 1.2, 1.4],
      ['ping', 'function', 1.4, 1.4],
    ]);
    expect(group.children[0]).toMatchObject({
      input: request,
      output: response,
      metadata: { responseCaptured: true },
    });
    expect(group.children[1]).toMatchObject({
      output: result,
      error: 'Unknown region',
    });
    expect(group.children[2].metadata).toMatchObject({
      responseCaptured: false,
    });
    expect(task).toMatchObject({
      name: 'task',
      children: [{ name: 'm', input: [{ role: 'user', content: 'go' }] }],
    });
  });

  it('keeps overlapping server groups distinct when names collide', () => {
    const root: RecordedSpan = { children: [] };
    const request: McpTrace[number]['request'] = {
      jsonrpc: '2.0',
      method: 'tools/list',
      id: 1,
    };
    const first: McpTrace[number] = {
      server: 'docs',
      from: 'client',
      start: 1000,
      end: 5000,
      request,
    };
    logTranscript(recorder(root), {
      prompt: '',
      agentReport: '',
      checks: [],
      judgeCalls: [],
      passed: true,
      toolLabels: [],
      transcript: [],
      mcpTrace: [
        first,
        { ...first, server: 'docs-mcp', start: 2000, end: 3000 },
        {
          ...first,
          start: 4000,
          end: 4000,
          request: { ...request, method: 'ping', id: 2 },
        },
      ],
    });
    const [execution] = root.children;
    expect(execution.end).toBe(5);
    const [docs, other] = execution.children;
    expect(docs).toMatchObject({
      name: 'MCP (docs)',
      start: 1,
      end: 5,
      children: [{ name: 'tools/list' }, { name: 'ping' }],
    });
    expect(other).toMatchObject({
      name: 'MCP (docs-mcp)',
      start: 2,
      end: 3,
      children: [{ name: 'tools/list', metadata: { server: 'docs-mcp' } }],
    });
  });

  it('logs back-to-back LLM spans per request, with teardown and score after task', () => {
    const root: RecordedSpan = { children: [] };
    const ms = (s: number) => (100 + s) * 1000;
    logTranscript(recorder(root), {
      prompt: 'go',
      agentReport: 'done',
      checks: [],
      judgeCalls: [],
      passed: true,
      modelId: 'm',
      startTime: 100,
      endTime: 150,
      agentEndTime: 140,
      scoringEndTime: 150,
      toolLabels: [],
      transcript: [
        {
          type: 'message',
          role: 'assistant',
          content: 'a',
          ts: ms(4),
          requestId: 'r1',
          usage: {
            inputTokens: 10,
            cacheReadInputTokens: 0,
            cacheWriteInputTokens: 0,
            outputTokens: 2,
          },
        },
        {
          type: 'tool_call',
          name: 'Skill',
          input: {},
          output: 'loaded',
          id: 't1',
          ts: ms(4),
          resultTs: ms(5),
          requestId: 'r1',
        },
        {
          type: 'tool_call',
          name: 'Bash',
          input: {},
          output: 'ok',
          id: 't2',
          ts: ms(8),
          resultTs: ms(31),
          requestId: 'r2',
        },
        {
          type: 'message',
          role: 'assistant',
          content: 'b',
          ts: ms(38),
          requestId: 'r3',
        },
      ],
    });
    const span = (
      type: string,
      name: string,
      start: number,
      end: number,
      ...children: RecordedSpan[]
    ) => ({
      type,
      name,
      start: 100 + start,
      end: 100 + end,
      children,
    });
    const call = (id: string, name: string) => ({
      id,
      type: 'function',
      function: { name, arguments: '{}' },
    });
    const prompt = { role: 'user', content: 'go' };
    const first = {
      role: 'assistant',
      content: 'a',
      tool_calls: [call('t1', 'Skill')],
    };
    const skillResult = { role: 'tool', tool_call_id: 't1', content: 'loaded' };
    const second = {
      role: 'assistant',
      content: '',
      tool_calls: [call('t2', 'Bash')],
    };
    const bashResult = { role: 'tool', tool_call_id: 't2', content: 'ok' };
    expect(root.children).toEqual([
      span(
        'function',
        'execution',
        0,
        40,
        span(
          'task',
          'task',
          0,
          38,
          {
            ...span('llm', 'm', 0, 4),
            input: [prompt],
            metrics: { prompt_tokens: 10, completion_tokens: 2, tokens: 12 },
          },
          span('tool', 'Skill', 4, 5),
          { ...span('llm', 'm', 5, 8), input: [prompt, first, skillResult] },
          span('tool', 'Bash', 8, 31),
          {
            ...span('llm', 'm', 31, 38),
            input: [prompt, first, skillResult, second, bashResult],
          }
        ),
        span('task', 'teardown', 38, 40)
      ),
      span('score', 'passed', 40, 50),
    ]);
  });

  it.each([
    ['recorded prompt', 102, 102],
    ['prompt before run start', 98, 100],
    ['prompt after first event', 109, 108],
  ])('starts task and the first LLM span at the %s', (_, promptTime, at) => {
    const root: RecordedSpan = { children: [] };
    logTranscript(recorder(root), {
      prompt: 'go',
      agentReport: '',
      checks: [],
      judgeCalls: [],
      passed: true,
      modelId: 'm',
      startTime: 100,
      endTime: 120,
      promptTime,
      agentEndTime: 110,
      scoringEndTime: 120,
      toolLabels: [],
      transcript: [
        { type: 'message', role: 'assistant', content: 'a', ts: 108_000 },
      ],
    });
    const { children } = root.children[0];
    expect(children.map(({ name, start, end }) => [name, start, end])).toEqual([
      ['setup', 100, at],
      ['task', at, 108],
      ['teardown', 108, 110],
    ]);
    expect(children[1]?.children[0]).toMatchObject({
      name: 'm',
      start: at,
      end: 108,
    });
  });

  it('starts LLM spans during a backgrounded command at the previous edge', () => {
    const root: RecordedSpan = { children: [] };
    const message = (requestId: string, s: number) => ({
      type: 'message' as const,
      role: 'assistant' as const,
      content: requestId,
      ts: (100 + s) * 1000,
      requestId,
    });
    logTranscript(recorder(root), {
      prompt: 'go',
      agentReport: '',
      checks: [],
      judgeCalls: [],
      passed: true,
      modelId: 'm',
      startTime: 100,
      toolLabels: [],
      transcript: [
        {
          type: 'tool_call',
          name: 'Bash',
          input: {},
          id: 't1',
          ts: 104_000,
          resultTs: 120_000,
          requestId: 'r1',
        },
        message('r2', 8),
        message('r3', 12),
        message('r4', 25),
      ],
    });
    expect(
      root.children[0].children[0]?.children.map(({ name, start, end }) => [
        name,
        start,
        end,
      ])
    ).toEqual([
      ['m', 100, 104],
      ['Bash', 104, 120],
      ['m', 104, 108],
      ['m', 108, 112],
      ['m', 120, 125],
    ]);
  });

  it('ends setup at a leading non-assistant message and starts task there', () => {
    const root: RecordedSpan = { children: [] };
    logTranscript(recorder(root), {
      prompt: '',
      agentReport: '',
      checks: [],
      judgeCalls: [],
      passed: false,
      startTime: 100,
      endTime: 120,
      agentEndTime: 110,
      scoringEndTime: 120,
      toolLabels: [],
      transcript: [
        { type: 'message', role: 'system', content: 'init', ts: 103_000 },
        { type: 'message', role: 'assistant', content: 'a', ts: 108_000 },
      ],
    });
    const { children } = root.children[0];
    expect(children.map(({ name, start, end }) => [name, start, end])).toEqual([
      ['setup', 100, 103],
      ['task', 103, 108],
      ['teardown', 108, 110],
    ]);
    expect(children[1]?.children.map((c) => c.name)).toEqual([
      'system',
      'assistant',
    ]);
  });

  it('keeps a zero-length score at the run end for results without recorded times', () => {
    const root: RecordedSpan = { children: [] };
    logTranscript(recorder(root), {
      prompt: '',
      agentReport: '',
      checks: [],
      judgeCalls: [],
      passed: true,
      startTime: 100,
      endTime: 170,
      toolLabels: [],
      transcript: [
        { type: 'message', role: 'assistant', content: 'a', ts: 104_000 },
      ],
    });
    expect(
      root.children.map(({ name, start, end }) => [name, start, end])
    ).toEqual([
      ['execution', 100, 104],
      ['passed', 170, 170],
    ]);
  });
});

describe('tool span cwd', () => {
  const toolMetadata = (transcript: unknown) => {
    const metadata: unknown[] = [];
    const sink = (): SpanSink => ({
      startSpan: sink,
      log(event) {
        if (event.metadata && 'tool_name' in event.metadata) {
          metadata.push(event.metadata);
        }
      },
      end() {},
    });
    logTranscript(sink(), {
      prompt: 'go',
      agentReport: '',
      checks: [],
      judgeCalls: [],
      passed: true,
      modelId: 'm',
      startTime: 100,
      endTime: 120,
      agentEndTime: 110,
      scoringEndTime: 120,
      toolLabels: [],
      transcript: transcriptSchema.parse(transcript),
    });
    return metadata;
  };

  it('puts a call cwd in tool span metadata and omits it otherwise', () => {
    expect(
      toolMetadata([
        { type: 'tool_call', name: 'Bash', ts: 101_000, cwd: '/work/a' },
        { type: 'tool_call', name: 'Bash', ts: 102_000 },
      ])
    ).toEqual([{ tool_name: 'Bash', cwd: '/work/a' }, { tool_name: 'Bash' }]);
  });

  it('parses transcript parts with and without cwd', () => {
    const parsed = transcriptSchema.parse([
      { type: 'tool_call', name: 'Bash', input: {}, cwd: '/work/a' },
      { type: 'tool_call', name: 'Bash', input: {} },
    ]);
    expect(parsed[0]).toMatchObject({ cwd: '/work/a' });
    expect(parsed[1]).not.toHaveProperty('cwd');
  });
});

describe('judge spans', () => {
  it('nests judge calls under the score span', () => {
    const spans: Record<string, unknown>[] = [];
    const sink = (parentName?: string): SpanSink => ({
      startSpan(args) {
        const span: Record<string, unknown> = { ...args, parentName };
        spans.push(span);
        return {
          ...sink(args?.name),
          log: (event) => Object.assign(span, event),
          end: (end) => Object.assign(span, end),
        };
      },
      log() {},
      end() {},
    });
    logTranscript(sink(), {
      prompt: '',
      agentReport: '',
      checks: [],
      passed: true,
      startTime: 100,
      endTime: 150,
      agentEndTime: 110,
      scoringEndTime: 150,
      toolLabels: [],
      transcript: [],
      judgeCalls: [
        {
          provider: 'openai',
          system: 'sys',
          prompt: 'Rubric:\nr',
          output: { passed: true, notes: 'ok' },
          model: 'gpt-6-sol',
          usage: { inputTokens: 100, outputTokens: 7, reasoningTokens: 5 },
          startedAt: 120_000,
          durationMs: 4000,
        },
      ],
    });
    expect(spans.find((span) => span.name === 'passed')).toMatchObject({
      type: 'score',
      spanAttributes: { purpose: 'scorer' },
    });
    expect(spans.find((span) => span.name === 'gpt-6-sol')).toMatchObject({
      parentName: 'passed',
      type: 'llm',
      spanAttributes: { purpose: 'scorer' },
      startTime: 120,
      endTime: 124,
      input: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'Rubric:\nr' },
      ],
      output: { passed: true, notes: 'ok' },
      metrics: {
        prompt_tokens: 100,
        completion_tokens: 7,
        completion_reasoning_tokens: 5,
        tokens: 107,
      },
      metadata: { model: 'gpt-6-sol', provider: 'openai' },
    });
  });

  it('omits unreported judge token counts', () => {
    expect(judgeMetrics({ outputTokens: 12 })).toEqual({
      completion_tokens: 12,
    });
  });
});

describe('unwrapShell', () => {
  it("drops Codex's bash -lc wrapper and leaves other commands alone", () => {
    expect(unwrapShell(`/bin/bash -lc "ls -la && cat 'a b'"`)).toBe(
      "ls -la && cat 'a b'"
    );
    expect(unwrapShell(`/bin/bash -lc "apply_patch <<'PATCH' x PATCH'`)).toBe(
      "apply_patch <<'PATCH' x PATCH"
    );
    expect(unwrapShell('supabase status')).toBe('supabase status');
  });
});
