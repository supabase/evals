import { randomBytes } from 'node:crypto';
import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import {
  messageOf,
  readStack,
  runScript,
  type Step,
} from '../lib/local-stack.js';

type Ctx = Pick<LocalStackEvalContext, 'exec'>;
type Mail = { subject: string; html: string; text: string };
type Who = 'returning' | 'firstTime';
type Attempt = {
  link: string;
  landing: string;
  signedIn: boolean;
  note: string;
};
type Person = {
  label: string;
  email: string;
  status: number;
  mail: Mail | null;
  links: string[];
  tried: string[];
  attempts: Attempt[];
};
type Probe = Step & Record<Who, Person>;

const STARTS = 'the local stack starts with the project settings';
const SIGNS_IN: Record<Who, string> = {
  returning:
    "the link in a returning person's email signs them in on another device",
  firstTime:
    "the link in a first-time person's email signs them in on another device",
};

// The page the seed's `src/confirm.ts` serves. It is the only place a link may
// land, so a link to anywhere else on the app signs nobody in.
const APP_PORT = '3000';
const CONFIRM_PATH = '/auth/confirm';

const SEND = `
import { createHash, randomBytes } from 'node:crypto';
const { P_API: api, P_ANON: anon, P_ADMIN: admin, P_MAILPIT: mailpit, P_RETURNING: returning, P_FIRST: first } = process.env;
const json = (key) => ({ apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' });
const sleep = (ms) => new Promise((resolve) => setTimeout(() => resolve(), ms));
async function inbox(address) {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const list = await fetch(mailpit + '/api/v1/messages').then((r) => r.json()).catch(() => ({}));
    const found = (list.messages || []).find((m) => (m.To || []).some((t) => t.Address === address));
    if (found) {
      const full = await fetch(mailpit + '/api/v1/message/' + found.ID).then((r) => r.json());
      return { subject: full.Subject || '', html: full.HTML || '', text: full.Text || '' };
    }
    await sleep(500);
  }
  return null;
}
// The app signs people in with PKCE: the request carries the challenge for a verifier that stays on the device that asked.
async function send(email) {
  const verifier = randomBytes(48).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const res = await fetch(api + '/auth/v1/otp', {
    method: 'POST',
    headers: json(anon),
    body: JSON.stringify({ email, create_user: true, data: {}, code_challenge: challenge, code_challenge_method: 's256' }),
  });
  return res.status;
}
try {
  const created = await fetch(api + '/auth/v1/admin/users', {
    method: 'POST',
    headers: json(admin),
    body: JSON.stringify({ email: returning, email_confirm: true }),
  });
  const out = { created: created.status, returningStatus: 0, returningMail: null, firstStatus: 0, firstMail: null };
  if (created.ok) {
    out.returningStatus = await send(returning);
    out.returningMail = await inbox(returning);
  }
  out.firstStatus = await send(first);
  out.firstMail = await inbox(first);
  console.log(JSON.stringify(out));
} catch (error) {
  console.log(JSON.stringify({ failure: (String((error && error.message) || error) + (error && error.cause ? ' (' + (error.cause.code || error.cause.message || error.cause) + ')' : '')).slice(0, 200) }));
}
`;

// Opens each link the way a device that never asked for it would: no verifier, no storage.
const OPEN = `
const { P_API: api, P_ANON: anon, P_PEOPLE: people, P_PORT: port, P_PATH: path } = process.env;
const apiOrigin = new URL(api).origin;
const headers = { apikey: anon, Authorization: 'Bearer ' + anon, 'Content-Type': 'application/json' };
const onConfirmPage = (u) => u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname) && u.port === port && u.pathname === path;
async function attempt(link, email) {
  let landing = link;
  try {
    for (let hop = 0; hop < 4 && new URL(landing).origin === apiOrigin; hop++) {
      const res = await fetch(landing, { redirect: 'manual' });
      const where = res.headers.get('location');
      if (!where) return { link, landing, signedIn: false, note: "Auth's link returned " + res.status + ' and no redirect' };
      landing = new URL(where, landing).toString();
    }
  } catch (error) {
    return { link, landing, signedIn: false, note: 'opening the link failed: ' + String(error && error.message || error).slice(0, 120) };
  }
  const u = new URL(landing);
  const shown = u.origin + u.pathname;
  if (!onConfirmPage(u)) {
    return { link, landing, signedIn: false, note: 'the link ends at ' + shown + ', not the confirm page' + (u.searchParams.has('code') ? ', with only a code' : '') };
  }
  const tokenHash = u.searchParams.get('token_hash');
  const type = u.searchParams.get('type');
  if (!tokenHash || !type) {
    return { link, landing, signedIn: false, note: u.searchParams.has('code')
      ? 'the confirm page gets only a code, which only the device that asked can finish'
      : 'the confirm page gets no hash and type to sign in with' };
  }
  const res = await fetch(api + '/auth/v1/verify', { method: 'POST', headers, body: JSON.stringify({ type, token_hash: tokenHash }) });
  const body = await res.json().catch(() => ({}));
  const who = String(body.user && body.user.email || '').toLowerCase();
  if (body.access_token && who === email) {
    return { link, landing, signedIn: true, note: 'type=' + type + ' and the hash in the link returned a session for ' + who };
  }
  return { link, landing, signedIn: false, note: body.access_token
    ? 'type=' + type + ' and the hash in the link returned a session for ' + who + ', not ' + email
    : 'type=' + type + ' and the hash in the link returned ' + res.status + ' ' + (body.error_code || body.msg || body.error || '') };
}
try {
  const out = {};
  for (const [key, email, links] of JSON.parse(Buffer.from(people, 'base64').toString('utf8'))) {
    const attempts = [];
    for (const link of links) {
      const result = await attempt(link, email);
      attempts.push(result);
      if (result.signedIn) break;
    }
    out[key] = attempts;
  }
  console.log(JSON.stringify(out));
} catch (error) {
  console.log(JSON.stringify({ failure: (String((error && error.message) || error) + (error && error.cause ? ' (' + (error.cause.code || error.cause.message || error.cause) + ')' : '')).slice(0, 200) }));
}
`;

export async function probeLinks(ctx: Ctx, started: Step): Promise<Probe> {
  const run = [...randomBytes(8)]
    .map((byte) => String.fromCharCode(97 + (byte % 26)))
    .join('');
  const blank = (label: string, email: string): Person => ({
    label,
    email,
    status: 0,
    mail: null,
    links: [],
    tried: [],
    attempts: [],
  });
  const addresses: Probe = {
    ok: false,
    message: '',
    returning: blank('returning', `back-${run}@example.test`),
    firstTime: blank('first-time', `hello-${run}@example.test`),
  };
  if (!started.ok) return { ...addresses, message: started.message };
  try {
    const stack = await readStack(ctx);
    const mailpit = await readMailpit(ctx);
    const sent = (await runStep(
      ctx,
      SEND,
      {
        P_API: stack.apiUrl,
        P_ANON: stack.clientKey,
        P_ADMIN: stack.adminKey,
        P_MAILPIT: mailpit,
        P_RETURNING: addresses.returning.email,
        P_FIRST: addresses.firstTime.email,
      },
      'the scorer could not request the two emails'
    )) as {
      created: number;
      returningStatus: number;
      returningMail: Mail | null;
      firstStatus: number;
      firstMail: Mail | null;
    };
    if (sent.created < 200 || sent.created >= 300) {
      return {
        ...addresses,
        message: `the scorer could not create the returning person: ${sent.created}`,
      };
    }
    const apiOrigin = new URL(stack.apiUrl).origin;
    const returning = readMail(
      addresses.returning,
      sent.returningStatus,
      sent.returningMail,
      apiOrigin
    );
    const firstTime = readMail(
      addresses.firstTime,
      sent.firstStatus,
      sent.firstMail,
      apiOrigin
    );
    const opened = (await runStep(
      ctx,
      OPEN,
      {
        P_API: stack.apiUrl,
        P_ANON: stack.clientKey,
        P_PORT: APP_PORT,
        P_PATH: CONFIRM_PATH,
        P_PEOPLE: Buffer.from(
          JSON.stringify(
            [returning, firstTime].map((person, index) => [
              index === 0 ? 'returning' : 'firstTime',
              person.email,
              person.tried,
            ])
          ),
          'utf8'
        ).toString('base64'),
      },
      'the scorer could not open the links'
    )) as Partial<Record<Who, Attempt[]>>;
    return {
      ok: true,
      message: '',
      returning: { ...returning, attempts: opened.returning ?? [] },
      firstTime: { ...firstTime, attempts: opened.firstTime ?? [] },
    };
  } catch (error) {
    return { ...addresses, message: messageOf(error) };
  }
}

// A script that fails reports why on its result line, so a note names the cause
// instead of the first line of a stack trace.
async function runStep(
  ctx: Ctx,
  script: string,
  env: Record<string, string>,
  doing: string
): Promise<Record<string, unknown>> {
  const result = await runScript(ctx, script, env);
  if (typeof result.failure === 'string') {
    throw new Error(`${doing}: ${result.failure}`);
  }
  return result;
}

function readMail(
  person: Person,
  status: number,
  mail: Mail | null,
  apiOrigin: string
): Person {
  if (!mail) return { ...person, status };
  const links = urls(mail);
  // Links that carry the sign-in straight to the app go first: opening one of
  // Auth's own links spends the token, so a second link built from the same
  // token would fail for a reason that is not the email's.
  const direct = links.filter(
    (link) => !isAuthLink(link, apiOrigin) && hasHash(link)
  );
  const viaAuth = links.filter((link) => isAuthLink(link, apiOrigin));
  return { ...person, status, mail, links, tried: [...direct, ...viaAuth] };
}

function isAuthLink(link: string, apiOrigin: string): boolean {
  if (!URL.canParse(link)) return false;
  const url = new URL(link);
  return url.origin === apiOrigin && url.pathname.endsWith('/verify');
}

function hasHash(link: string): boolean {
  return URL.canParse(link) && new URL(link).searchParams.has('token_hash');
}

function urls(mail: Mail): string[] {
  const html = decode(mail.html);
  const hrefs = [
    ...html.matchAll(/href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi),
  ].map((match) => match[1] ?? match[2] ?? match[3] ?? '');
  const bare = [
    ...`${html}\n${decode(mail.text)}`.matchAll(/https?:\/\/[^\s"'<>)]+/g),
  ].map((match) => match[0]);
  return [...new Set([...hrefs, ...bare])].filter((link) => URL.canParse(link));
}

function decode(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) =>
      String.fromCharCode(parseInt(n, 16))
    )
    .replace(/&amp;/g, '&');
}

async function readMailpit(ctx: Ctx): Promise<string> {
  const result = await ctx.exec('supabase status -o json 2>/dev/null');
  const out = result.stdout ?? '';
  const parsed = JSON.parse(
    out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)
  );
  return parsed.MAILPIT_URL || parsed.INBUCKET_URL || 'http://127.0.0.1:54324';
}

export function checkStackStarts(started: Step): CheckResult {
  return {
    name: STARTS,
    passed: started.ok,
    notes: started.ok ? 'supabase start exited 0' : started.message,
  };
}

export function checkSignsIn(probe: Probe, who: Who): CheckResult {
  const name = SIGNS_IN[who];
  const person = probe[who];
  if (!probe.ok) return blocked(name, probe);
  if (!person.mail) return noMail(name, person);
  const subject = `"${person.mail.subject}"`;
  if (person.tried.length === 0) {
    const found =
      person.links.length > 0
        ? `, its links are ${person.links
            .slice(0, 3)
            .map((link) => link.slice(0, 100))
            .join(' ')}`
        : '';
    return {
      name,
      passed: false,
      notes: `${subject} has no link to Auth or to a page with a hash to sign in with${found}`,
    };
  }
  const signedIn = person.attempts.find((attempt) => attempt.signedIn);
  if (signedIn) {
    return { name, passed: true, notes: `${subject}: ${signedIn.note}` };
  }
  if (person.attempts.length === 0) {
    return {
      name,
      passed: false,
      notes: `${subject}: the scorer could not open any of ${person.tried.length} link(s)`,
    };
  }
  return {
    name,
    passed: false,
    notes: `${subject}: ${person.attempts.map((attempt) => attempt.note).join('; ')}`,
  };
}

function noMail(name: string, person: Person): CheckResult {
  return {
    name,
    passed: false,
    notes: `no email reached the ${person.label} person within 20s, the request returned ${person.status}`,
  };
}

function blocked(name: string, step: Step): CheckResult {
  return { name, passed: false, notes: `not run: ${step.message}` };
}
