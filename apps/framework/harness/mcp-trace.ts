import { once } from 'node:events';
import { createServer, request, type IncomingMessage } from 'node:http';
import { StringDecoder } from 'node:string_decoder';
import type { AgentHarness, AgentRunArgs } from '@supabase-evals/core';
import { createParser } from 'eventsource-parser';
import { z } from 'zod';

const message = z.looseObject({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.number(), z.string(), z.null()]).optional(),
  method: z.string().optional(),
});

export const mcpTraceSchema = z.array(
  z.object({
    server: z.string(),
    from: z.enum(['client', 'server']),
    start: z.number(),
    end: z.number(),
    request: message,
    response: message.optional(),
  })
);
export type McpTrace = z.infer<typeof mcpTraceSchema>;
type Exchange = McpTrace[number];

function observe(stream: IncomingMessage, record: (data: string) => void) {
  const decoder = new StringDecoder();
  const sse = stream.headers['content-type']?.startsWith('text/event-stream')
    ? createParser({ onEvent: ({ data }) => record(data) })
    : undefined;
  let body = '';
  stream.on('data', (chunk: Buffer) => {
    const text = decoder.write(chunk);
    if (sse) sse.feed(text);
    else body += text;
  });
  stream.on('end', () => {
    if (!sse && body) record(body + decoder.end());
  });
}

function recorder(
  server: string,
  trace: McpTrace,
  elicitations: Map<string | number, Exchange>
) {
  // Clients can reuse IDs on separate POSTs. Elicitation replies arrive on a new POST.
  const calls = new Map<string | number, Exchange>();
  return (from: Exchange['from'], data: string) => {
    let value: unknown;
    try {
      value = JSON.parse(data);
    } catch {
      return;
    }
    const parsed = message.safeParse(value);
    if (!parsed.success) return;
    const rpc = parsed.data;
    const now = Date.now();
    const clientRequest = rpc.method ? from === 'client' : from === 'server';
    const pending = clientRequest ? calls : elicitations;
    if (rpc.method) {
      const exchange = { server, from, start: now, end: now, request: rpc };
      trace.push(exchange);
      if (rpc.id != null) pending.set(rpc.id, exchange);
    } else {
      if (rpc.id == null) return;
      const exchange = pending.get(rpc.id);
      if (!exchange) return;
      exchange.response = rpc;
      exchange.end = now;
      pending.delete(rpc.id);
    }
  };
}

function createTraceProxy(
  server: string,
  target: URL,
  token: string,
  trace: McpTrace
) {
  const elicitations = new Map<string | number, Exchange>();
  return createServer((req, res) => {
    if (req.headers.authorization !== token) {
      res.writeHead(401).end();
      return;
    }
    if (req.url !== target.pathname + target.search) {
      res.writeHead(404).end();
      return;
    }
    const record = recorder(server, trace, elicitations);
    const upstream = request(
      target,
      {
        method: req.method,
        headers: { ...req.headers, 'accept-encoding': 'identity' },
      },
      (response) => {
        res.writeHead(response.statusCode ?? 502, response.headers);
        res.flushHeaders();
        observe(response, (data) => record('server', data));
        response.on('error', () => res.destroy());
        response.pipe(res);
      }
    );
    upstream.on('error', () => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end();
    });
    res.on('close', () => upstream.destroy());
    observe(req, (data) => record('client', data));
    req.pipe(upstream);
  });
}

export async function runWithMcpTrace(
  agent: Pick<AgentHarness, 'run' | 'runsInSandbox'>,
  args: AgentRunArgs
) {
  const trace: McpTrace = [];
  const servers = { ...args.mcpServers };
  const listeners: ReturnType<typeof createServer>[] = [];
  try {
    for (const [server, config] of Object.entries(servers)) {
      if (config.type !== 'http') continue;
      const target = new URL(config.url);
      const token = config.headers?.Authorization;
      if (
        target.protocol !== 'http:' ||
        target.hostname !== '127.0.0.1' ||
        !token?.startsWith('Bearer ')
      )
        continue;

      const proxy = createTraceProxy(server, target, token, trace);
      proxy.listen(0, agent.runsInSandbox ? '0.0.0.0' : '127.0.0.1');
      listeners.push(proxy);
      await once(proxy, 'listening');
      const address = proxy.address();
      if (!address || typeof address === 'string')
        throw new Error('Missing MCP proxy port');
      const url = new URL(target);
      url.port = String(address.port);
      servers[server] = { ...config, url: url.href };
    }
    const run = await agent.run({ ...args, mcpServers: servers });
    return { ...run, mcpTrace: trace };
  } finally {
    for (const proxy of listeners) {
      proxy.closeAllConnections();
      await proxy[Symbol.asyncDispose]();
    }
  }
}
