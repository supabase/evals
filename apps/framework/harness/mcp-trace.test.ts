import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { expect, it } from 'vitest';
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
  const endpoint = await tracing.proxy('supabase', {
    url,
    bindAddress: '127.0.0.1',
    authorization: 'Bearer test',
  });
  return (data: unknown, token = 'test', path = '/mcp') =>
    fetch(new URL(path, endpoint), {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify(data),
    });
}

it('pairs a streamed elicitation and its reply separately from the tool call with the same ID', async () => {
  const call = { jsonrpc: '2.0', id: 0, method: 'tools/call' };
  const form = { ...call, method: 'elicitation/create' };
  const reply = { jsonrpc: '2.0', id: 0, result: { action: 'accept' } };
  const result = { jsonrpc: '2.0', id: 0, result: { content: [] } };
  let requests = 0;
  await using server = createServer(async (req, res) => {
    requests++;
    if (req.headers.authorization !== 'Bearer test') {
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
  await using tracing = createMcpTrace();
  const post = await connect(server, tracing);
  expect((await post(call, 'wrong')).status).toBe(401);
  expect(await (await post(call)).text()).toContain(JSON.stringify(form));
  expect((await post(reply)).status).toBe(202);
  expect(requests).toBe(3);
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
  await using server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.url === '/drop') res.destroy();
      else res.writeHead(400).end(JSON.stringify(error));
    });
  });
  await using tracing = createMcpTrace();
  const post = await connect(server, tracing);
  expect((await post(first, 'test', '/drop')).status).toBe(502);
  const response = await post(second);
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual(error);
  expect(tracing.trace).toMatchObject([
    { request: first },
    { request: second, response: error },
  ]);
  expect(tracing.trace[0].response).toBeUndefined();
});
