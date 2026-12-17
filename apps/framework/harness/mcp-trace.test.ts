import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { expect, it, vi } from 'vitest';
import { createMcpTrace } from './mcp-trace.js';

async function connect(
  server: Server,
  tracing: ReturnType<typeof createMcpTrace>
) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing port');
  const url = `http://127.0.0.1:${address.port}/mcp`;
  const { custom } = await tracing.wrap({
    custom: { type: 'http', url, headers: { Authorization: 'Bearer test' } },
  });
  if (custom.type !== 'http') throw new Error('Expected an HTTP server');
  return (data: unknown, headers = custom.headers) =>
    fetch(custom.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(data),
    });
}

it('leaves stdio unchanged and gives each HTTP server its own proxy key', async () => {
  await using tracing = createMcpTrace(false);
  const stdio = { command: 'example' };
  const { first, second, local } = await tracing.wrap({
    first: { type: 'http', url: 'http://127.0.0.1:1234/mcp?features=docs' },
    second: { type: 'http', url: 'https://example.com/mcp' },
    local: stdio,
  });
  expect(local).toBe(stdio);
  if (first.type !== 'http' || second.type !== 'http')
    throw new Error('Expected HTTP servers');
  expect(new URL(first.url).search).toBe('?features=docs');
  expect((await fetch(first.url, { headers: second.headers })).status).toBe(
    403
  );
  expect(
    (await fetch(new URL('/other', first.url), { headers: first.headers }))
      .status
  ).toBe(404);
  expect(tracing.trace).toEqual([]);
});

it('pairs a streamed elicitation and its reply separately from the tool call with the same ID', async () => {
  const call = { jsonrpc: '2.0', id: 0, method: 'tools/call' };
  const form = { ...call, method: 'elicitation/create' };
  const reply = { jsonrpc: '2.0', id: 0, result: { action: 'accept' } };
  const result = { jsonrpc: '2.0', id: 0, result: { content: [] } };
  let requests = 0;
  await using server = createServer(async (req, res) => {
    requests++;
    if (
      req.headers['x-eval-proxy'] ||
      req.headers.authorization !== 'Bearer test'
    ) {
      res.writeHead(401).end();
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    if (JSON.parse(body).method) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: ' + JSON.stringify(form).slice(0, 10));
      res.end(
        JSON.stringify(form).slice(10) +
          '\n\ndata: ' +
          JSON.stringify(result) +
          '\n\n'
      );
    } else res.writeHead(202).end();
  });
  await using tracing = createMcpTrace(false);
  const post = await connect(server, tracing);
  expect((await post(call, {})).status).toBe(403);
  expect(await (await post(call)).text()).toContain(JSON.stringify(form));
  expect((await post(reply)).status).toBe(202);
  expect(requests).toBe(2);
  expect(tracing.trace).toMatchObject([
    { from: 'client', request: call, response: result },
    { from: 'server', request: form, response: reply },
  ]);
});

it('keeps unanswered requests and JSON-RPC errors returned with HTTP 400', async () => {
  const first = { jsonrpc: '2.0', method: 'ping', id: 1 };
  const second = { ...first, id: 2 };
  const error = {
    jsonrpc: '2.0',
    id: 2,
    error: { code: -32600, message: 'Invalid Request' },
  };
  await using server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (JSON.parse(body).id === first.id) res.destroy();
    else res.writeHead(400).end(JSON.stringify(error));
  });
  await using tracing = createMcpTrace(false);
  const post = await connect(server, tracing);
  using warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect((await post(first)).status).toBe(502);
  expect(warn).toHaveBeenCalledWith('MCP proxy for custom failed (ECONNRESET)');
  const response = await post(second);
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual(error);
  expect(tracing.trace).toMatchObject([
    { request: first },
    { request: second, response: error },
  ]);
  expect(tracing.trace[0].response).toBeUndefined();
});
