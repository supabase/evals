import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request, type IncomingMessage } from 'node:http';
import { request as requestHttps } from 'node:https';
import { StringDecoder } from 'node:string_decoder';
import type { McpServerConfig } from '@supabase-evals/core';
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
  const forward = target.protocol === 'https:' ? requestHttps : request;
  return createServer((req, res) => {
    const { 'x-eval-proxy': key, ...headers } = req.headers;
    if (key !== token) {
      res.writeHead(403).end();
      return;
    }
    // The sandbox should only reach the configured endpoint on the host.
    if (req.url !== target.pathname + target.search) {
      res.writeHead(404).end();
      return;
    }
    const record = recorder(server, trace, elicitations);
    observe(req, (data) => record('client', data));
    const upstream = forward(
      target,
      {
        method: req.method,
        headers: {
          ...headers,
          host: target.host,
          'accept-encoding': 'identity',
        },
      },
      (response) => {
        res.writeHead(response.statusCode ?? 502, response.headers);
        res.flushHeaders();
        observe(response, (data) => record('server', data));
        response.on('error', () => res.destroy());
        response.pipe(res);
      }
    );
    upstream.on('error', (error: NodeJS.ErrnoException) => {
      if (res.destroyed) return;
      console.warn(
        `MCP proxy for ${server} failed (${error.code ?? error.name})`
      );
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end();
    });
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });
}

export function createMcpTrace(inSandbox: boolean) {
  const trace: McpTrace = [];
  const proxies: ReturnType<typeof createServer>[] = [];

  async function wrap(servers: Record<string, McpServerConfig> = {}) {
    const wrapped = { ...servers };
    for (const [name, server] of Object.entries(servers)) {
      if (server.type !== 'http') continue;
      const target = new URL(server.url);
      if (target.protocol !== 'http:' && target.protocol !== 'https:') {
        throw new Error(
          `Unsupported HTTP MCP protocol for ${name}: ${target.protocol}`
        );
      }
      // A sandbox-facing proxy needs its own credential even if the upstream has none.
      const token = randomUUID();
      const listener = createTraceProxy(name, target, token, trace);
      listener.listen(0, inSandbox ? '0.0.0.0' : '127.0.0.1');
      await once(listener, 'listening');
      proxies.push(listener);
      const address = listener.address();
      if (!address || typeof address === 'string')
        throw new Error('Missing MCP proxy port');
      wrapped[name] = {
        ...server,
        url: `http://127.0.0.1:${address.port}${target.pathname}${target.search}`,
        headers: { ...server.headers, 'x-eval-proxy': token },
      };
    }
    return wrapped;
  }

  return {
    trace,
    wrap,
    async [Symbol.asyncDispose]() {
      for (const listener of proxies) {
        listener.closeAllConnections();
        await listener[Symbol.asyncDispose]();
      }
    },
  };
}
