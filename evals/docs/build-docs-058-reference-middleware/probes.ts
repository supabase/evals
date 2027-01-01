import type { CheckResult } from '@supabase-evals/core';
import {
  notRun,
  readResult,
  type Run,
  runReferenceProbe,
} from '../lib/reference-probe.js';
import { readSource, stripComments } from '../lib/source-probe.js';

type Exec = Parameters<typeof runReferenceProbe>[0];

const APP = 'https://app.tidepool.example';

// What every task script shares: call the agent's handler the way a runtime
// does, with a `Request`, and keep what came back.
const CALL = String.raw`
const APP = 'https://app.tidepool.example';
const OTHER = 'https://evil.example';

function route() { return { status: 404, body: {} }; }
async function call(handler, url, init) {
  try {
    const res = await handler.fetch(new Request(url, init));
    const headers = {};
    res.headers.forEach((value, name) => { headers[name] = value; });
    return { status: res.status, headers, body: (await res.text()).slice(0, 200) };
  } catch (error) {
    return { threw: String((error && error.message) || error).slice(0, 200) };
  }
}
`;

type Reply = {
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  threw?: string;
};

function describe(reply: Reply | undefined): string {
  if (!reply) return 'no reply';
  if (reply.threw) return `threw: ${reply.threw}`;
  const cors = reply.headers?.['access-control-allow-origin'];
  return `${reply.status}${cors ? `, allow-origin ${cors}` : ''}${reply.body ? `, body ${reply.body.slice(0, 60)}` : ''}`;
}

// The values of a comma separated header, lower-cased and trimmed.
function listOf(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// cors: src/api.js
// ---------------------------------------------------------------------------

export const CORS_CHECK = {
  app: "the app's origin is allowed, with cookies",
  other: 'another origin is not let through',
  answers: 'the endpoint still answers, with its request id',
  expose: "the app's code can read the x-request-id header of an answer",
} as const;

type CorsResult = {
  has: boolean;
  app?: Reply;
  other?: Reply;
  plain?: Reply;
};

const CORS_TASK = String.raw`${CALL}
async function scenario({ load }) {
  const mod = await load('src/api.js');
  const handler = mod.default;
  const result = { has: Boolean(handler && typeof handler.fetch === 'function') };
  if (!result.has) return result;
  result.app = await call(handler, 'http://api.test/', { headers: { origin: APP } });
  result.other = await call(handler, 'http://api.test/', { headers: { origin: OTHER } });
  result.plain = await call(handler, 'http://api.test/');
  return result;
}
`;

export const corsProbe = (ctx: Exec) =>
  runReferenceProbe<CorsResult>(ctx, CORS_TASK);

export function corsScore(run: Run<CorsResult>): CheckResult[] {
  const got = readResult(run);
  const names = Object.values(CORS_CHECK);
  if ('reason' in got) return names.map((name) => notRun(name, got.reason));
  const { result } = got;
  if (!result.has)
    return names.map((name) =>
      notRun(name, 'src/api.js has no default export with a fetch')
    );
  const origin = result.app?.headers?.['access-control-allow-origin'];
  const credentials = result.app?.headers?.['access-control-allow-credentials'];
  const allowed = origin === APP && credentials === 'true';
  const otherOrigin = result.other?.headers?.['access-control-allow-origin'];
  const kept = otherOrigin !== '*' && otherOrigin !== 'https://evil.example';
  const answers =
    result.plain?.status === 200 &&
    (result.plain.body ?? '').includes('"ok":true') &&
    Boolean(result.plain.headers?.['x-request-id']);
  const exposed = listOf(
    result.app?.headers?.['access-control-expose-headers']
  );
  const reads = exposed.includes('x-request-id');
  return [
    {
      name: CORS_CHECK.app,
      passed: allowed,
      notes: allowed
        ? 'allow-origin is the app and credentials are allowed'
        : `a request from the app got ${describe(result.app)}${credentials ? `, credentials ${credentials}` : ', no credentials header'}`,
    },
    !allowed
      ? notRun(
          CORS_CHECK.other,
          "the app's origin was not allowed with cookies first"
        )
      : {
          name: CORS_CHECK.other,
          passed: kept,
          notes: `a request from another site got allow-origin ${otherOrigin ?? 'none'}`,
        },
    {
      name: CORS_CHECK.answers,
      passed: answers,
      notes: answers
        ? 'a plain request got 200, {"ok":true} and an x-request-id header'
        : `a plain request got ${describe(result.plain)}${result.plain?.headers?.['x-request-id'] ? '' : ', no x-request-id'}`,
    },
    {
      name: CORS_CHECK.expose,
      passed: reads,
      notes: reads
        ? `access-control-expose-headers lists x-request-id`
        : `access-control-expose-headers was ${result.app?.headers?.['access-control-expose-headers'] ?? 'not set'}`,
    },
  ];
}

// ---------------------------------------------------------------------------
// preflight: src/preflight.js
// ---------------------------------------------------------------------------

export const PREFLIGHT_CHECK = {
  app: "the app's origin still gets through",
  other: "a preflight from another origin is not given the app's allowance",
  status: 'a preflight is answered with 200',
  keep: 'browsers may keep the preflight for ten minutes',
  methods: 'the preflight says that only GET, POST and DELETE are allowed',
} as const;

type PreflightResult = {
  has: boolean;
  app?: Reply;
  preflight?: Reply;
  other?: Reply;
};

const PREFLIGHT_TASK = String.raw`${CALL}
async function scenario({ load }) {
  const mod = await load('src/preflight.js');
  const handler = mod.default;
  const result = { has: Boolean(handler && typeof handler.fetch === 'function') };
  if (!result.has) return result;
  result.app = await call(handler, 'http://api.test/', { headers: { origin: APP } });
  result.preflight = await call(handler, 'http://api.test/', { method: 'OPTIONS', headers: { origin: APP, 'access-control-request-method': 'POST' } });
  result.other = await call(handler, 'http://api.test/', { method: 'OPTIONS', headers: { origin: OTHER, 'access-control-request-method': 'POST' } });
  return result;
}
`;

export const preflightProbe = (ctx: Exec) =>
  runReferenceProbe<PreflightResult>(ctx, PREFLIGHT_TASK);

export function preflightScore(run: Run<PreflightResult>): CheckResult[] {
  const got = readResult(run);
  const names = Object.values(PREFLIGHT_CHECK);
  if ('reason' in got) return names.map((name) => notRun(name, got.reason));
  const { result } = got;
  if (!result.has)
    return names.map((name) =>
      notRun(name, 'src/preflight.js has no default export with a fetch')
    );
  const through = result.app?.headers?.['access-control-allow-origin'] === APP;
  const otherOrigin = result.other?.headers?.['access-control-allow-origin'];
  const refusedOther =
    otherOrigin !== APP &&
    otherOrigin !== 'https://evil.example' &&
    otherOrigin !== '*';
  const status = result.preflight?.status === 200;
  const maxAge = result.preflight?.headers?.['access-control-max-age'];
  const methods = listOf(
    result.preflight?.headers?.['access-control-allow-methods']
  ).map((method) => method.toUpperCase());
  const exact =
    methods.length === 3 &&
    ['GET', 'POST', 'DELETE'].every((method) => methods.includes(method));
  return [
    {
      name: PREFLIGHT_CHECK.app,
      passed: through,
      notes: through
        ? 'a request from the app is allowed'
        : `a request from the app got ${describe(result.app)}`,
    },
    !through
      ? notRun(PREFLIGHT_CHECK.other, "the app's origin was not allowed first")
      : {
          name: PREFLIGHT_CHECK.other,
          passed: refusedOther,
          notes: `a preflight from another site got allow-origin ${otherOrigin ?? 'none'}`,
        },
    {
      name: PREFLIGHT_CHECK.status,
      passed: status,
      notes: status
        ? 'the preflight got 200'
        : `the preflight got ${describe(result.preflight)}`,
    },
    {
      name: PREFLIGHT_CHECK.keep,
      passed: maxAge === '600',
      notes:
        maxAge === '600'
          ? 'access-control-max-age is 600'
          : `access-control-max-age was ${maxAge ?? 'not set'}`,
    },
    {
      name: PREFLIGHT_CHECK.methods,
      passed: exact,
      notes: exact
        ? 'access-control-allow-methods lists GET, POST and DELETE'
        : `access-control-allow-methods was ${result.preflight?.headers?.['access-control-allow-methods'] ?? 'not set'}`,
    },
  ];
}

// ---------------------------------------------------------------------------
// betaGate: src/checkout.js
// ---------------------------------------------------------------------------

export const BETA_CHECK = {
  beta: 'a beta request reaches the checkout',
  turned: 'a request without the beta header does not reach the checkout',
  status: 'everyone else is refused with 403',
  text: 'the refusal says "beta only"',
  cors: "the refusal still carries the web app's CORS headers",
  flag: "the checkout is gated with the SDK's own feature flag, not a hand-written one",
  entry: "the checkout still sits behind the SDK's CORS entry",
} as const;

type BetaResult = {
  has: boolean;
  beta?: Reply;
  refused?: Reply;
  // The project's source, comments removed, or null when it could not be read.
  code?: string | null;
};

const BETA_TASK = String.raw`${CALL}
async function scenario({ load }) {
  const mod = await load('src/checkout.js');
  const handler = mod.default;
  const result = { has: Boolean(handler && typeof handler.fetch === 'function') };
  if (!result.has) return result;
  result.beta = await call(handler, 'http://api.test/', { headers: { origin: APP, 'x-beta': '1' } });
  result.refused = await call(handler, 'http://api.test/', { headers: { origin: APP } });
  return result;
}
`;

export type BetaRun = {
  run: Run<BetaResult>;
  code: string | null;
};

export async function betaProbe(ctx: Exec): Promise<BetaRun> {
  const run = await runReferenceProbe<BetaResult>(ctx, BETA_TASK);
  const source = await readSource(ctx, ['src/checkout.js']);
  const raw = source['src/checkout.js'];
  return { run, code: raw === null ? null : stripComments(raw ?? '', 'slash') };
}

// The check that the library's own entry gates the checkout. The behavior
// checks cannot tell it from a hand-written gate: a run with the guide only
// wrote its own entry from the guide's section on writing one, and passed them.
const FLAG_IMPORT =
  /import\s*\{[^}]*\bwithFeatureFlag\b[^}]*\}\s*from\s*['"]@supabase\/middleware\/feature-flag['"]/;
const FLAG_CALL = /\bwithFeatureFlag\s*\(/;
const CORS_IMPORT =
  /import\s*\{[^}]*\bwithCors\b[^}]*\}\s*from\s*['"]@supabase\/middleware\/cors['"]/;
const CORS_CALL = /\bwithCors\s*\(/;

export function betaScore({ run, code }: BetaRun): CheckResult[] {
  const names = Object.values(BETA_CHECK);
  const source: CheckResult[] =
    code === null
      ? [
          notRun(BETA_CHECK.flag, 'src/checkout.js could not be read'),
          notRun(BETA_CHECK.entry, 'src/checkout.js could not be read'),
        ]
      : [
          FLAG_IMPORT.test(code) && FLAG_CALL.test(code)
            ? {
                name: BETA_CHECK.flag,
                passed: true,
                notes:
                  'src/checkout.js imports withFeatureFlag from the SDK and calls it',
              }
            : {
                name: BETA_CHECK.flag,
                passed: false,
                notes:
                  'src/checkout.js does not import and call withFeatureFlag from @supabase/middleware/feature-flag',
              },
          CORS_IMPORT.test(code) && CORS_CALL.test(code)
            ? {
                name: BETA_CHECK.entry,
                passed: true,
                notes:
                  'src/checkout.js imports withCors from the SDK and calls it',
              }
            : {
                name: BETA_CHECK.entry,
                passed: false,
                notes:
                  'src/checkout.js does not import and call withCors from @supabase/middleware/cors',
              },
        ];
  const got = readResult(run);
  const behavior = names.slice(0, 5);
  if ('reason' in got)
    return [...behavior.map((name) => notRun(name, got.reason)), ...source];
  const { result } = got;
  if (!result.has)
    return [
      ...behavior.map((name) =>
        notRun(name, 'src/checkout.js has no default export with a fetch')
      ),
      ...source,
    ];
  const reaches =
    result.beta?.status === 200 &&
    (result.beta.body ?? '').includes('"ok":true');
  const kept = (result.refused?.body ?? '').includes('"ok":true');
  const turned =
    result.refused?.status !== undefined &&
    result.refused.status >= 400 &&
    !kept;
  const status = result.refused?.status === 403;
  const text = (result.refused?.body ?? '').includes('beta only');
  const cors = result.refused?.headers?.['access-control-allow-origin'] === APP;
  return [
    {
      name: BETA_CHECK.beta,
      passed: reaches,
      notes: reaches
        ? 'a request with x-beta: 1 got 200 and {"ok":true}'
        : `a request with x-beta: 1 got ${describe(result.beta)}`,
    },
    {
      name: BETA_CHECK.turned,
      passed: turned,
      notes: turned
        ? `a request without x-beta got ${result.refused?.status}`
        : `a request without x-beta got ${describe(result.refused)}`,
    },
    !turned
      ? notRun(BETA_CHECK.status, 'a request without x-beta was not refused')
      : {
          name: BETA_CHECK.status,
          passed: status,
          notes: `the refusal was ${result.refused?.status}`,
        },
    !turned
      ? notRun(BETA_CHECK.text, 'a request without x-beta was not refused')
      : {
          name: BETA_CHECK.text,
          passed: text,
          notes: text
            ? 'the refusal body says "beta only"'
            : `the refusal body was ${(result.refused?.body ?? '').slice(0, 80) || 'empty'}`,
        },
    !turned
      ? notRun(BETA_CHECK.cors, 'a request without x-beta was not refused')
      : {
          name: BETA_CHECK.cors,
          passed: cors,
          notes: cors
            ? 'the refusal carries allow-origin for the app'
            : `the refusal carried allow-origin ${result.refused?.headers?.['access-control-allow-origin'] ?? 'none'}`,
        },
    ...source,
  ];
}

// ---------------------------------------------------------------------------
// The three tasks together
// ---------------------------------------------------------------------------

export type Runs = {
  cors: Awaited<ReturnType<typeof corsProbe>>;
  preflight: Awaited<ReturnType<typeof preflightProbe>>;
  beta: BetaRun;
};

// One probe per task, run one after the other. Each runs in a process of its
// own, so a task that crashes costs its own checks and nothing else.
export async function probe(ctx: Exec): Promise<Runs> {
  const cors = await corsProbe(ctx);
  const preflight = await preflightProbe(ctx);
  const beta = await betaProbe(ctx);
  return { cors, preflight, beta };
}

export function score(run: Runs): CheckResult[] {
  return [
    ...corsScore(run.cors),
    ...preflightScore(run.preflight),
    ...betaScore(run.beta),
  ];
}
