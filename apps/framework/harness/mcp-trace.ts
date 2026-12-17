import { once } from 'node:events';
import { createServer, request, type IncomingMessage } from 'node:http';
import { StringDecoder } from 'node:string_decoder';
import type { McpHttpProxy } from '@supabase-evals/core';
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
  authorization: string,
  trace: McpTrace
) {
  const elicitations = new Map<string | number, Exchange>();
  return createServer((req, res) => {
    // Only observe this run's traffic. The server handles authentication.
    const record =
      req.headers.authorization === authorization
        ? recorder(server, trace, elicitations)
        : undefined;
    if (record) observe(req, (data) => record('client', data));
    const upstream = request(
      target,
      {
        path: req.url,
        method: req.method,
        headers: { ...req.headers, 'accept-encoding': 'identity' },
      },
      (response) => {
        res.writeHead(response.statusCode ?? 502, response.headers);
        res.flushHeaders();
        if (record) observe(response, (data) => record('server', data));
        response.on('error', () => res.destroy());
        response.pipe(res);
      }
    );
    upstream.on('error', () => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end();
    });
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });
}

export function createMcpTrace() {
  const trace: McpTrace = [];
  const proxies: ReturnType<typeof createServer>[] = [];
  const proxy: McpHttpProxy = async (
    name,
    { url, bindAddress, authorization }
  ) => {
    const target = new URL(url);
    const listener = createTraceProxy(name, target, authorization, trace);
    listener.listen(0, bindAddress);
    await once(listener, 'listening');
    proxies.push(listener);
    const address = listener.address();
    if (!address || typeof address === 'string')
      throw new Error('Missing MCP proxy port');
    const endpoint = new URL(url);
    endpoint.port = String(address.port);
    return endpoint.href;
  };
  return {
    trace,
    proxy,
    async [Symbol.asyncDispose]() {
      for (const listener of proxies) {
        listener.closeAllConnections();
        await listener[Symbol.asyncDispose]();
      }
    },
  };
}
