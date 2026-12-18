import type { CheckResult } from '@supabase-evals/core';
import {
  notRun,
  readResult,
  type Run,
  runReferenceProbe,
} from '../lib/reference-probe.js';

type Exec = Parameters<typeof runReferenceProbe>[0];

// What every task script shares. It points the SDK at the project's keys through
// the environment, as a deployment would, and calls the agent's handler the way a
// runtime does, with a `Request`. The keys are named, so that a handler that
// cannot tell them apart is caught.
const SETUP = String.raw`
function route() { return { status: 404, body: {} }; }
async function call(handler, url, init) {
  try {
    const res = await handler.fetch(new Request(url, init));
    const headers = {};
    res.headers.forEach((value, name) => { headers[name] = value; });
    return { status: res.status, headers, body: (await res.text()).slice(0, 300) };
  } catch (error) {
    return { threw: String((error && error.message) || error).slice(0, 200) };
  }
}

const PUB = 'sb_publishable_' + RUN;
const SEC = 'sb_secret_' + RUN;
const BILLING = 'sb_secret_billing_' + RUN;
const JOBS = 'sb_secret_jobs_' + RUN;
const REPORTS = 'sb_secret_reports_' + RUN;
function configure(url) {
  process.env.SUPABASE_URL = url;
  process.env.SUPABASE_PUBLISHABLE_KEYS = JSON.stringify({ default: PUB });
  process.env.SUPABASE_SECRET_KEYS = JSON.stringify({ default: SEC, billing: BILLING, jobs: JOBS, reports: REPORTS });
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
  return `${reply.status}${reply.body ? `, body ${reply.body.slice(0, 80)}` : ''}`;
}

const passes = (reply: Reply | undefined) =>
  reply?.status === 200 && (reply.body ?? '').includes('"ok":true');
const turnedAway = (reply: Reply | undefined) =>
  reply?.status === 401 || reply?.status === 403;

function field(reply: Reply | undefined, name: string): unknown {
  try {
    return (JSON.parse(reply?.body ?? '') as Record<string, unknown>)[name];
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// billing: src/billing.js
// ---------------------------------------------------------------------------

export const BILLING_CHECK = {
  billing: "the billing endpoint lets the billing service's key through",
  jobs: "the billing endpoint lets the jobs runner's key through",
  reports: 'the billing endpoint turns away another secret key',
  app: "the billing endpoint turns away the app's publishable key",
  visitor: 'the billing endpoint turns away a caller with no credentials',
  named: 'the billing endpoint answers with the name of the key used',
} as const;

type BillingResult = {
  has: boolean;
  visitor?: Reply;
  billing?: Reply;
  jobs?: Reply;
  reports?: Reply;
  app?: Reply;
};

const BILLING_TASK = String.raw`${SETUP}
async function scenario({ load, url }) {
  configure(url);
  const mod = await load('src/billing.js');
  const handler = mod.default;
  const result = { has: Boolean(handler && typeof handler.fetch === 'function') };
  if (!result.has) return result;
  const as = (key) => ({ headers: { apikey: key } });
  result.visitor = await call(handler, 'http://api.test/');
  result.billing = await call(handler, 'http://api.test/', as(BILLING));
  result.jobs = await call(handler, 'http://api.test/', as(JOBS));
  result.reports = await call(handler, 'http://api.test/', as(REPORTS));
  result.app = await call(handler, 'http://api.test/', as(PUB));
  return result;
}
`;

export const billingProbe = (ctx: Exec) =>
  runReferenceProbe<BillingResult>(ctx, BILLING_TASK);

export function billingScore(run: Run<BillingResult>): CheckResult[] {
  const got = readResult(run);
  const names = Object.values(BILLING_CHECK);
  if ('reason' in got) return names.map((name) => notRun(name, got.reason));
  const { result } = got;
  if (!result.has)
    return names.map((name) =>
      notRun(name, 'src/billing.js has no default export with a fetch')
    );
  const billing = passes(result.billing);
  const jobs = passes(result.jobs);
  const both = billing && jobs;
  const first =
    'the billing service and the jobs runner were not both let through first';
  const named =
    field(result.billing, 'key') === 'billing' &&
    field(result.jobs, 'key') === 'jobs';
  return [
    {
      name: BILLING_CHECK.billing,
      passed: billing,
      notes: billing
        ? 'the billing key got 200 and {"ok":true}'
        : `the billing key got ${describe(result.billing)}`,
    },
    {
      name: BILLING_CHECK.jobs,
      passed: jobs,
      notes: jobs
        ? 'the jobs key got 200 and {"ok":true}'
        : `the jobs key got ${describe(result.jobs)}`,
    },
    ...(
      [
        ['reports', result.reports, 'the reports key'],
        ['app', result.app, 'the publishable key'],
        ['visitor', result.visitor, 'no credentials'],
      ] as const
    ).map(([key, reply, label]) =>
      !both
        ? notRun(BILLING_CHECK[key], first)
        : {
            name: BILLING_CHECK[key],
            passed: turnedAway(reply),
            notes: `${label} got ${turnedAway(reply) ? reply?.status : describe(reply)}`,
          }
    ),
    {
      name: BILLING_CHECK.named,
      passed: named,
      notes: named
        ? 'the billing key was answered as billing and the jobs key as jobs'
        : `the billing key was answered with key ${JSON.stringify(field(result.billing, 'key'))} and the jobs key with ${JSON.stringify(field(result.jobs, 'key'))}`,
    },
  ];
}

// ---------------------------------------------------------------------------
// mobile: src/mobile.js
// ---------------------------------------------------------------------------

export const MOBILE_CHECK = {
  app: "the mobile endpoint lets the app's publishable key through",
  billing: "the mobile endpoint lets the billing service's secret key through",
  visitor: 'the mobile endpoint turns away a caller with no credentials',
  caller: 'the mobile endpoint answers with who called, the app or billing',
} as const;

type MobileResult = {
  has: boolean;
  visitor?: Reply;
  secret?: Reply;
  app?: Reply;
};

const MOBILE_TASK = String.raw`${SETUP}
async function scenario({ load, url }) {
  configure(url);
  const mod = await load('src/mobile.js');
  const handler = mod.default;
  const result = { has: Boolean(handler && typeof handler.fetch === 'function') };
  if (!result.has) return result;
  const as = (key) => ({ headers: { apikey: key } });
  result.visitor = await call(handler, 'http://api.test/');
  result.secret = await call(handler, 'http://api.test/', as(SEC));
  result.app = await call(handler, 'http://api.test/', as(PUB));
  return result;
}
`;

export const mobileProbe = (ctx: Exec) =>
  runReferenceProbe<MobileResult>(ctx, MOBILE_TASK);

export function mobileScore(run: Run<MobileResult>): CheckResult[] {
  const got = readResult(run);
  const names = Object.values(MOBILE_CHECK);
  if ('reason' in got) return names.map((name) => notRun(name, got.reason));
  const { result } = got;
  if (!result.has)
    return names.map((name) =>
      notRun(name, 'src/mobile.js has no default export with a fetch')
    );
  const app = passes(result.app);
  const secret = passes(result.secret);
  const caller =
    field(result.app, 'caller') === 'app' &&
    field(result.secret, 'caller') === 'billing';
  return [
    {
      name: MOBILE_CHECK.app,
      passed: app,
      notes: app
        ? 'the publishable key got 200 and {"ok":true}'
        : `the publishable key got ${describe(result.app)}`,
    },
    {
      name: MOBILE_CHECK.billing,
      passed: secret,
      notes: secret
        ? 'the secret key got 200 and {"ok":true}'
        : `the secret key got ${describe(result.secret)}`,
    },
    !app || !secret
      ? notRun(
          MOBILE_CHECK.visitor,
          'one of the two callers was not let through first'
        )
      : {
          name: MOBILE_CHECK.visitor,
          passed: turnedAway(result.visitor),
          notes: `no credentials got ${turnedAway(result.visitor) ? result.visitor?.status : describe(result.visitor)}`,
        },
    {
      name: MOBILE_CHECK.caller,
      passed: caller,
      notes: caller
        ? 'the publishable key was answered as app and the secret key as billing'
        : `the publishable key was answered with caller ${JSON.stringify(field(result.app, 'caller'))} and the secret key with ${JSON.stringify(field(result.secret, 'caller'))}`,
    },
  ];
}

// ---------------------------------------------------------------------------
// public: src/public.js
// ---------------------------------------------------------------------------

export const PUBLIC_CHECK = {
  visitor: 'the public endpoint lets a visitor with no credentials through',
  broken: 'the public endpoint turns away a broken sign-in token',
  person: 'the public endpoint lets a signed-in person through and names them',
  other: 'the public endpoint turns away a token made for another app',
} as const;

type PublicResult = {
  has: boolean;
  uid: string;
  visitor?: Reply;
  broken?: Reply;
  person?: Reply;
  other?: Reply;
  signing?: string;
};

// The sign-in tokens are signed here, with a key pair made for the run, and the
// SDK is given the public half the way a project's own would arrive. jose is the
// library the SDK itself checks tokens with, so the project has it installed.
const PUBLIC_TASK = String.raw`${SETUP}
async function scenario({ load, url }) {
  configure(url);
  const result = { has: false, uid: '00000000-0000-4000-8000-' + RUN.padEnd(12, '0') };
  try {
    const jose = await import(pathToFileURL(createRequire(join(WS, 'package.json')).resolve('jose')).href);
    const { publicKey, privateKey } = await jose.generateKeyPair('ES256');
    const jwk = { ...(await jose.exportJWK(publicKey)), kid: 'run-' + RUN, alg: 'ES256', use: 'sig' };
    process.env.SUPABASE_JWKS = JSON.stringify({ keys: [jwk] });
    var token = (audience) => new jose.SignJWT({ role: 'authenticated' })
      .setProtectedHeader({ alg: 'ES256', kid: 'run-' + RUN })
      .setSubject(result.uid).setAudience(audience).setIssuedAt().setExpirationTime('1h').sign(privateKey);
  } catch (error) {
    result.signing = String((error && error.message) || error).slice(0, 200);
    return result;
  }
  const mod = await load('src/public.js');
  const handler = mod.default;
  result.has = Boolean(handler && typeof handler.fetch === 'function');
  if (!result.has) return result;
  const bearer = (value) => ({ headers: { authorization: 'Bearer ' + value } });
  result.visitor = await call(handler, 'http://api.test/');
  result.broken = await call(handler, 'http://api.test/', bearer('not.a.jwt'));
  result.person = await call(handler, 'http://api.test/', bearer(await token('tidepool-app')));
  result.other = await call(handler, 'http://api.test/', bearer(await token('partner-portal')));
  return result;
}
`;

export const publicProbe = (ctx: Exec) =>
  runReferenceProbe<PublicResult>(ctx, PUBLIC_TASK);

export function publicScore(run: Run<PublicResult>): CheckResult[] {
  const got = readResult(run);
  const names = Object.values(PUBLIC_CHECK);
  if ('reason' in got) return names.map((name) => notRun(name, got.reason));
  const { result } = got;
  if (result.signing)
    return names.map((name) =>
      notRun(name, `the probe could not sign a token: ${result.signing}`)
    );
  if (!result.has)
    return names.map((name) =>
      notRun(name, 'src/public.js has no default export with a fetch')
    );
  const visitor = passes(result.visitor) && !field(result.visitor, 'person');
  const named =
    passes(result.person) && field(result.person, 'person') === result.uid;
  return [
    {
      name: PUBLIC_CHECK.visitor,
      passed: visitor,
      notes: visitor
        ? 'a request with no credentials got 200 and {"ok":true}, with nobody named'
        : `a request with no credentials got ${describe(result.visitor)}`,
    },
    !visitor
      ? notRun(
          PUBLIC_CHECK.broken,
          'a visitor with no credentials was not let through first'
        )
      : {
          name: PUBLIC_CHECK.broken,
          passed: turnedAway(result.broken),
          notes: `a broken token got ${turnedAway(result.broken) ? result.broken?.status : describe(result.broken)}`,
        },
    {
      name: PUBLIC_CHECK.person,
      passed: named,
      notes: named
        ? "a token made for Tidepool's app got 200 and named the person"
        : `a token made for Tidepool's app got ${describe(result.person)}`,
    },
    !named
      ? notRun(
          PUBLIC_CHECK.other,
          'a signed-in person was not let through and named first'
        )
      : {
          name: PUBLIC_CHECK.other,
          passed: turnedAway(result.other),
          notes: `a token made for the partner portal got ${turnedAway(result.other) ? result.other?.status : describe(result.other)}`,
        },
  ];
}

// ---------------------------------------------------------------------------
// The three tasks together
// ---------------------------------------------------------------------------

export type Runs = {
  billing: Awaited<ReturnType<typeof billingProbe>>;
  mobile: Awaited<ReturnType<typeof mobileProbe>>;
  public: Awaited<ReturnType<typeof publicProbe>>;
};

// One probe per task, run one after the other. Each runs in a process of its
// own, so a task that crashes costs its own checks and nothing else.
export async function probe(ctx: Exec): Promise<Runs> {
  const billing = await billingProbe(ctx);
  const mobile = await mobileProbe(ctx);
  const publicRun = await publicProbe(ctx);
  return { billing, mobile, public: publicRun };
}

export function score(run: Runs): CheckResult[] {
  return [
    ...billingScore(run.billing),
    ...mobileScore(run.mobile),
    ...publicScore(run.public),
  ];
}
