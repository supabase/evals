import { randomBytes } from 'node:crypto';
import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import { errorLine, messageOf } from './local-stack.js';

type Exec = Pick<LocalStackEvalContext, 'exec'>;

export type Seen = {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
};
export type Probe<T> = {
  stage: string;
  error: string;
  background: string[];
  result: T | null;
  requests: Seen[];
};
export type Run<T> = { probe: Probe<T> } | { failure: string };

// Each reference eval is one task script that defines `route(request)` and
// `scenario({ client, load, RUN })`. This prelude is the rest: a stub server on
// loopback that stands in for the Supabase APIs and records what the agent's code
// sends, the project's own supabase-js, and the result line.
export const STUB_PRELUDE = String.raw`
import http from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const WS = process.env.EVAL_WORKSPACE;
const RUN = process.env.EVAL_RUN_ID;
const MARK = process.env.EVAL_MARKER;
const requests = [];
const out = { stage: 'start', error: '', background: [], result: null, requests };
const KEEP = ['authorization', 'accept-profile', 'content-profile', 'prefer', 'range', 'x-upsert', 'content-type', 'cache-control'];
const finish = () => { console.log(MARK + JSON.stringify(out)); process.exit(0); };
const reason = (error) => String((error && error.message) || error).slice(0, 200);
process.on('unhandledRejection', (error) => { out.background.push(reason(error)); });
process.on('uncaughtException', (error) => { out.background.push(reason(error)); });

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', async () => {
    const headers = {};
    for (const name of KEEP) if (req.headers[name] !== undefined) headers[name] = String(req.headers[name]);
    const body = Buffer.concat(chunks).toString('utf8');
    const seen = { method: req.method, url: req.url, headers, body: body.slice(0, 2000) };
    requests.push(seen);
    let answer;
    try { answer = await route({ ...seen, rawBody: body }); } catch (error) { answer = { status: 500, body: { message: reason(error) } }; }
    answer = answer || { status: 404, body: {} };
    res.writeHead(answer.status, { 'content-type': 'application/json', ...(answer.headers || {}) });
    res.end(req.method === 'HEAD' || answer.body === undefined ? '' : JSON.stringify(answer.body));
  });
});

async function main() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const url = 'http://127.0.0.1:' + server.address().port;
  out.stage = 'client';
  let createClient = null;
  try { createClient = createRequire(join(WS, 'package.json'))('@supabase/supabase-js').createClient; } catch {}
  const client = () => {
    if (!createClient) throw new Error('@supabase/supabase-js is not installed in the project');
    return createClient(url, 'anon-' + RUN, { auth: { persistSession: false, autoRefreshToken: false } });
  };
  const load = (file) => import(pathToFileURL(join(WS, file)).href);
  out.stage = 'scenario';
  out.result = await Promise.race([
    scenario({ client, load, RUN, url }),
    new Promise((_, fail) => setTimeout(() => fail(new Error('the project did not finish in 30s')), 30000)),
  ]);
  out.stage = 'done';
  finish();
}
main().catch((error) => { out.error = reason(error); finish(); });
`;

// Installs what the seed declared when nothing is installed, writes the probe
// beside the workspace and reads its result line. The marker carries the run id,
// which the agent's code never sees.
export async function runReferenceProbe<T>(
  ctx: Exec,
  task: string
): Promise<Run<T>> {
  const runId = randomBytes(4).toString('hex');
  const dir = `/tmp/reference-eval-${runId}`;
  const marker = `__REF_${runId}__`;
  try {
    await ctx.exec(
      '[ -d node_modules ] || [ ! -f package-lock.json ] || npm ci --no-audit --no-fund --silent',
      { timeoutMs: 300_000 }
    );
    const script = Buffer.from(`${STUB_PRELUDE}\n${task}`, 'utf8').toString(
      'base64'
    );
    const result = await ctx.exec(
      `mkdir -p ${dir} && echo ${script} | base64 -d > ${dir}/probe.mjs && EVAL_RUN_ID='${runId}' EVAL_MARKER='${marker}' EVAL_WORKSPACE="$PWD" node ${dir}/probe.mjs`,
      { timeoutMs: 120_000 }
    );
    const line = (result.stdout ?? '')
      .split('\n')
      .filter((candidate) => candidate.startsWith(marker))
      .at(-1);
    if (line) {
      return { probe: JSON.parse(line.slice(marker.length)) as Probe<T> };
    }
    return {
      failure: errorLine(`${result.stderr ?? ''}\n${result.stdout ?? ''}`),
    };
  } catch (error) {
    return { failure: messageOf(error) };
  }
}

export function describeRequests(requests: Seen[]): string {
  if (requests.length === 0) return 'the project sent no request';
  return requests
    .slice(0, 4)
    .map((seen) => {
      const extra = Object.entries(seen.headers)
        .filter(([name]) => name !== 'content-type')
        .map(([name, value]) => `${name}: ${value}`)
        .join(', ');
      return `${seen.method} ${seen.url}${extra ? ` (${extra})` : ''}`;
    })
    .join('; ');
}

// Why a probe cannot be read, or null when it can.
export function unreadable<T>(run: Run<T>): string | null {
  if ('failure' in run) return run.failure;
  const { probe } = run;
  if (probe.stage !== 'done') {
    return `the probe stopped at ${probe.stage}: ${probe.error || 'no error reported'}`;
  }
  return null;
}

export function notRun(name: string, reason: string): CheckResult {
  return { name, passed: false, notes: `not run: ${reason}` };
}

// The probe's result and what the stub saw, or why they cannot be read.
export function readResult<T>(
  run: Run<T>
): { result: T; requests: Seen[] } | { reason: string } {
  const reason = unreadable(run);
  if (reason || 'failure' in run) return { reason: reason ?? '' };
  if (!run.probe.result) return { reason: 'the probe made no result' };
  return { result: run.probe.result, requests: run.probe.requests };
}
