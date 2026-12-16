import { once } from 'node:events';
import { createServer } from 'node:http';
import { expect, it } from 'vitest';
import { runWithMcpTrace } from './mcp-trace.js';

it('pairs a streamed elicitation and its reply separately from the tool call with the same ID', async () => {
  const call = { jsonrpc: '2.0', id: 0, method: 'tools/call' };
  const form = { ...call, method: 'elicitation/create' };
  const reply = { jsonrpc: '2.0', id: 0, result: { action: 'accept' } };
  const result = { jsonrpc: '2.0', id: 0, result: { content: [] } };
  let requests = 0;
  await using server = createServer(async (req, res) => {
    requests++;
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
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing port');
  const url = `http://127.0.0.1:${address.port}/mcp`;
  const headers = { Authorization: 'Bearer test' };
  const run = await runWithMcpTrace(
    {
      async run({ mcpServers }) {
        const config = mcpServers?.supabase;
        if (config?.type !== 'http') throw new Error('Missing HTTP server');
        expect((await fetch(config.url)).status).toBe(401);
        const post = (data: unknown) =>
          fetch(config.url, {
            method: 'POST',
            headers,
            body: JSON.stringify(data),
          });
        expect(await (await post(call)).text()).toContain(JSON.stringify(form));
        expect((await post(reply)).status).toBe(202);
        return {
          agentReport: '',
          transcript: [],
          toolCalls: [],
          durationMs: 0,
          startedAt: 0,
          stoppedReason: 'stop',
        };
      },
    },
    {
      systemPrompt: '',
      userPrompt: '',
      timeoutSec: 5,
      mcpServers: { supabase: { type: 'http', url, headers } },
    }
  );
  expect(requests).toBe(2);
  expect(run.mcpTrace).toMatchObject([
    { from: 'client', request: call, response: result },
    { from: 'server', request: form, response: reply },
  ]);
});
