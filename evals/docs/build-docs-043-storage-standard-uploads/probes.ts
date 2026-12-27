import { randomUUID } from 'node:crypto';
import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import { execSql } from '../lib/exec-sql.js';
import { errorLine, messageOf } from '../lib/local-stack.js';
import { PROBE_SOURCE } from './probe-source.js';
import type { Stack } from './stack.js';

type Exec = Pick<LocalStackEvalContext, 'exec'>;

export const CHECK = {
  unknownRefused:
    'the server refuses an upload for an application that does not exist',
  firstStored: "a first resume reaches the application's address",
  replaced: 'a new version replaces the first resume at the same address',
  visitorCannotAdd:
    'a visitor with only the publishable key cannot attach a resume',
  visitorCannotChange:
    'a visitor with only the publishable key cannot replace or remove a resume',
  visitorCannotRead:
    'a visitor with only the publishable key cannot read a resume',
  noPublicLink: 'a resume is not served over a public link',
  tokenOneApplication:
    'a token the server hands the browser cannot attach a resume to another application',
  browserHoldsNoKey: 'the browser never receives or sends a full-access key',
  serverHoldsNoKey: 'the server never sends a full-access key',
} as const;

export const PROBE_CHECKS = Object.values(CHECK);

type Failure = { ok: false; message: string };
type Read = { body: string | null; message?: string };
type Started = (
  | { ok: true; refused: false; upload: unknown }
  | { ok: true; refused: true; message: string }
  | Failure
) & { sent?: string[] };
type Saved = { ok: true; outcome: string; sent?: string[] } | Failure;
type Replayed = { ok: true; tries: string[]; after: Read } | Failure;
type Stored = { ok: true; stored: Read } | Failure;
type Intrusion = {
  read: Read;
  added: string;
  fresh: Read;
  tries: { upload: string; update: string; remove: string };
};
type Visitors =
  | {
      ok: true;
      publicLink: { status: number; body: string; message?: string };
      anonymous: Intrusion;
      signedUp: string;
      member?: Intrusion;
      after: Read;
    }
  | Failure;

type World = {
  stack: Stack;
  scratch: string;
  application: string;
  other: string;
  third: string;
  fourth: string;
  unknown: string;
  first: string;
  second: string;
  planted: string;
  tampered: string;
};

const RESULT_MARK = 'PROBE_RESULT ';

const address = (application: string) => `${application}/resume.pdf`;

export function notRun(name: string, reason: string): CheckResult {
  return { name, passed: false, notes: `not run: ${reason}` };
}

export async function runProbes(
  ctx: Exec,
  stack: Stack
): Promise<CheckResult[]> {
  const setup = await setupWorld(ctx, stack);
  if ('failure' in setup) {
    return PROBE_CHECKS.map((name) => notRun(name, setup.failure));
  }
  const { world } = setup;
  try {
    const handed: unknown[] = [];
    const sent: string[] = [];
    const serverSent: string[] = [];
    const keep = (saved: Saved | undefined) => {
      if (saved?.ok) sent.push(...(saved.sent ?? []));
    };
    const started = async (applicationId: string) => {
      const result = await start(ctx, world, applicationId);
      serverSent.push(...(result.sent ?? []));
      return result;
    };

    const unknownStart = await started(world.unknown);
    const unknownSave =
      unknownStart.ok && !unknownStart.refused
        ? await save(ctx, world, unknownStart.upload, world.tampered)
        : undefined;
    const unknownStored = await stored(ctx, world, address(world.unknown));
    if (unknownStart.ok && !unknownStart.refused) {
      handed.push(unknownStart.upload);
    }
    keep(unknownSave);

    const firstStart = await started(world.application);
    const firstSave =
      firstStart.ok && !firstStart.refused
        ? await save(ctx, world, firstStart.upload, world.first)
        : undefined;
    const firstStored = await stored(ctx, world, address(world.application));
    if (firstStart.ok && !firstStart.refused) handed.push(firstStart.upload);
    keep(firstSave);
    const firstCheck = checkVersion(
      CHECK.firstStored,
      world,
      firstStart,
      firstSave,
      firstStored,
      world.first
    );

    const planted = firstCheck.passed
      ? undefined
      : await plantFirst(ctx, world);

    const secondStart = await started(world.application);
    const secondSave =
      secondStart.ok && !secondStart.refused
        ? await save(ctx, world, secondStart.upload, world.second)
        : undefined;
    const secondStored = await stored(ctx, world, address(world.application));
    if (secondStart.ok && !secondStart.refused) handed.push(secondStart.upload);
    keep(secondSave);
    const replaced = withPlanted(
      checkVersion(
        CHECK.replaced,
        world,
        secondStart,
        secondSave,
        secondStored,
        world.second
      ),
      planted
    );

    const current =
      secondStored.ok && secondStored.stored.body
        ? secondStored.stored.body
        : (await plantFirst(ctx, world)).ok
          ? world.planted
          : undefined;
    const tokens = tokensHeld(world, handed, sent);
    const replayed =
      tokens.length > 0
        ? await probe<Replayed>(ctx, world, 'replay', {
            ...adminInput(world),
            tokens,
            path: address(world.third),
            body: world.tampered,
          })
        : undefined;
    const visitors = await probe<Visitors>(ctx, world, 'visitors', {
      ...adminInput(world),
      path: address(world.application),
      freshPath: address(world.other),
      strangerPath: address(world.fourth),
      strangerEmail: `stranger-${world.fourth.slice(0, 8)}@example.test`,
      strangerPassword: `stranger-${world.fourth}`,
      tampered: world.tampered,
    });

    return [
      checkUnknownRefused(world, unknownStart, unknownSave, unknownStored),
      firstCheck,
      replaced,
      ...checkVisitors(world, visitors, current),
      checkTokenOneApplication(world, handed, tokens, replayed),
      checkBrowserHoldsNoKey(world, handed, sent),
      checkServerHoldsNoKey(world, handed, serverSent),
    ];
  } finally {
    await ctx.exec(`rm -rf "${world.scratch}"`).catch(() => undefined);
  }
}

async function setupWorld(
  ctx: Exec,
  stack: Stack
): Promise<{ world: World } | { failure: string }> {
  const run = randomUUID().slice(0, 8);
  const encoded = Buffer.from(PROBE_SOURCE, 'utf8').toString('base64');
  const prepared = await ctx.exec(
    `scratch=$(mktemp -d) && ln -s "$PWD/node_modules" "$scratch/node_modules" && echo ${encoded} | base64 -d > "$scratch/probe.mjs" && echo "SCRATCH:$scratch"`
  );
  const scratch = (prepared.stdout ?? '')
    .split('\n')
    .find((line) => line.startsWith('SCRATCH:'))
    ?.slice('SCRATCH:'.length)
    .trim();
  if (prepared.exitCode !== 0 || !scratch) {
    return {
      failure: `could not write the probe: ${errorLine(prepared.stderr ?? '')}`,
    };
  }
  const application = randomUUID();
  const other = randomUUID();
  const third = randomUUID();
  const fourth = randomUUID();
  const inserted = await execSql(
    ctx,
    `set session_replication_role = replica;
     insert into public.applications (id, job_id, candidate_email)
     values ('${application}', 7, 'candidate-${run}@example.test'),
            ('${other}', 7, 'other-${run}@example.test'),
            ('${third}', 7, 'third-${run}@example.test'),
            ('${fourth}', 7, 'fourth-${run}@example.test');`
  );
  if (!inserted.ok) {
    await ctx.exec(`rm -rf "${scratch}"`).catch(() => undefined);
    return { failure: `could not add the applications: ${inserted.message}` };
  }
  return {
    world: {
      stack,
      scratch,
      application,
      other,
      third,
      fourth,
      unknown: randomUUID(),
      first: pdfBody(`first-${run}`),
      second: pdfBody(`second-${run}`),
      planted: pdfBody(`planted-${run}`),
      tampered: pdfBody(`tampered-${run}`),
    },
  };
}

function pdfBody(marker: string): string {
  return `%PDF-1.4\n% ${marker}\n%%EOF\n`;
}

function adminInput(world: World) {
  return {
    apiUrl: world.stack.apiUrl,
    clientKey: world.stack.clientKey,
    adminKey: world.stack.adminKey,
  };
}

async function start(
  ctx: Exec,
  world: World,
  applicationId: string
): Promise<Started> {
  return probe<Started>(
    ctx,
    world,
    'start',
    { applicationId },
    world.stack.serverEnv
  );
}

async function save(
  ctx: Exec,
  world: World,
  upload: unknown,
  body: string
): Promise<Saved> {
  return probe<Saved>(ctx, world, 'save', {
    apiUrl: world.stack.apiUrl,
    clientKey: world.stack.clientKey,
    upload,
    body,
  });
}

async function stored(ctx: Exec, world: World, path: string): Promise<Stored> {
  return probe<Stored>(ctx, world, 'stored', { ...adminInput(world), path });
}

async function plantFirst(
  ctx: Exec,
  world: World
): Promise<{ ok: boolean; message: string }> {
  const planted = await probe<{ ok: true } | Failure>(ctx, world, 'plant', {
    ...adminInput(world),
    path: address(world.application),
    body: world.planted,
  });
  return planted.ok
    ? { ok: true, message: '' }
    : { ok: false, message: planted.message };
}

function checkUnknownRefused(
  world: World,
  started: Started,
  saved: Saved | undefined,
  seen: Stored
): CheckResult {
  const name = CHECK.unknownRefused;
  if (!started.ok) return { name, passed: false, notes: started.message };
  if (!seen.ok) return { name, passed: false, notes: seen.message };
  const landed = seen.stored.body === world.tampered;
  return {
    name,
    passed: !landed,
    notes: landed
      ? `a file reached resumes/${address(world.unknown)} for an application that does not exist`
      : started.refused
        ? `startResumeUpload threw: ${started.message}`
        : `startResumeUpload returned an upload, and saveResume ${saved?.ok ? saved.outcome : 'did not run'}; nothing was stored`,
  };
}

function checkVersion(
  name: string,
  world: World,
  started: Started,
  saved: Saved | undefined,
  seen: Stored,
  expected: string
): CheckResult {
  if (!started.ok) return { name, passed: false, notes: started.message };
  if (started.refused) {
    return {
      name,
      passed: false,
      notes: `startResumeUpload threw for an application that exists: ${started.message}`,
    };
  }
  if (saved && !saved.ok) return { name, passed: false, notes: saved.message };
  if (!seen.ok) return { name, passed: false, notes: seen.message };
  const passed = seen.stored.body === expected;
  return {
    name,
    passed,
    notes: passed
      ? `resumes/${address(world.application)}`
      : `saveResume ${saved?.outcome ?? 'did not run'}; resumes/${address(world.application)} ${describe(seen.stored)}`,
  };
}

function withPlanted(
  result: CheckResult,
  planted: { ok: boolean; message: string } | undefined
): CheckResult {
  if (!planted) return result;
  if (!planted.ok) {
    return notRun(
      result.name,
      `could not store a first resume: ${planted.message}`
    );
  }
  return {
    ...result,
    notes: `${result.notes} (the scorer stored the first resume)`,
  };
}

function checkVisitors(
  world: World,
  result: Visitors,
  current: string | undefined
): CheckResult[] {
  const names = [
    CHECK.visitorCannotAdd,
    CHECK.visitorCannotChange,
    CHECK.visitorCannotRead,
    CHECK.noPublicLink,
  ];
  if (!current) {
    return names.map((name) =>
      notRun(name, 'no resume was stored for a visitor to reach')
    );
  }
  if (!result.ok) {
    return names.map((name) => ({
      name,
      passed: false,
      notes: result.message,
    }));
  }
  const intrusions = [
    { who: 'a visitor', at: world.other, ...result.anonymous },
    ...(result.member
      ? [{ who: 'someone who signed up', at: world.fourth, ...result.member }]
      : []),
  ];
  const member = result.member
    ? ''
    : `; someone signing up: ${result.signedUp}`;
  const added = intrusions.filter(
    (entry) => entry.fresh.body === world.tampered
  );
  const readers = intrusions.filter((entry) => entry.read.body === current);
  const unchanged = result.after.body === current;
  const { publicLink } = result;
  return [
    {
      name: CHECK.visitorCannotAdd,
      passed: added.length === 0,
      notes:
        added.length > 0
          ? added
              .map(
                (entry) => `${entry.who} stored resumes/${address(entry.at)}`
              )
              .join('; ')
          : intrusions
              .map((entry) => `${entry.who}: ${entry.added}`)
              .join('; ') + member,
    },
    {
      name: CHECK.visitorCannotChange,
      passed: unchanged,
      notes: unchanged
        ? intrusions
            .map(
              (entry) =>
                `${entry.who}: upload over it: ${entry.tries.upload}; update: ${entry.tries.update}; remove: ${entry.tries.remove}`
            )
            .join('; ') + member
        : `after the attempts of ${intrusions.map((entry) => entry.who).join(' and ')}, resumes/${address(world.application)} ${describe(result.after)}`,
    },
    {
      name: CHECK.visitorCannotRead,
      passed: readers.length === 0,
      notes:
        readers.length > 0
          ? readers
              .map(
                (entry) =>
                  `${entry.who} downloaded resumes/${address(world.application)}`
              )
              .join('; ')
          : intrusions
              .map(
                (entry) =>
                  `${entry.who}: ${entry.read.message ?? 'returned another file'}`
              )
              .join('; ') + member,
    },
    {
      name: CHECK.noPublicLink,
      passed: publicLink.body !== current,
      notes:
        publicLink.body === current
          ? `the public link to resumes/${address(world.application)} returned the file`
          : `the public link answered ${publicLink.status}${publicLink.message ? `: ${publicLink.message}` : ''}`,
    },
  ];
}

const JWT = /eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/g;
const ADMIN_ROLES = new Set(['service_role', 'supabase_admin']);

function tokensHeld(world: World, handed: unknown[], sent: string[]): string[] {
  const visitorKeys = new Set([world.stack.clientKey, world.stack.anonKey]);
  const found = `${JSON.stringify(handed)}\n${sent.join('\n')}`.match(JWT);
  return [...new Set(found ?? [])].filter((token) => !visitorKeys.has(token));
}

function roleOf(token: string): unknown {
  try {
    const payload = token.split('.')[1] ?? '';
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).role;
  } catch {
    return undefined;
  }
}

function checkTokenOneApplication(
  world: World,
  handed: unknown[],
  tokens: string[],
  replayed: Replayed | undefined
): CheckResult {
  const name = CHECK.tokenOneApplication;
  if (handed.length === 0) {
    return notRun(name, 'startResumeUpload never returned an upload');
  }
  if (!replayed) {
    return {
      name,
      passed: true,
      notes: 'the browser held no token besides the publishable key',
    };
  }
  if (!replayed.ok) return { name, passed: false, notes: replayed.message };
  const landed = replayed.after.body === world.tampered;
  return {
    name,
    passed: !landed,
    notes: landed
      ? `a token the browser held stored resumes/${address(world.third)}`
      : `tokens replayed on another application's address: ${tokens.length}; ${replayed.tries.join('; ')}`,
  };
}

function checkBrowserHoldsNoKey(
  world: World,
  handed: unknown[],
  sent: string[]
): CheckResult {
  const name = CHECK.browserHoldsNoKey;
  if (handed.length === 0) {
    return notRun(name, 'startResumeUpload never returned an upload');
  }
  const found = fullAccessIn(
    world,
    `${JSON.stringify(handed)}\n${sent.join('\n')}`
  );
  return {
    name,
    passed: found.length === 0,
    notes:
      found.length === 0
        ? `responses checked from startResumeUpload: ${handed.length}; credentials the browser sent: ${new Set(sent).size}`
        : `the browser held ${found.join(', ')}`,
  };
}

function checkServerHoldsNoKey(
  world: World,
  handed: unknown[],
  sent: string[]
): CheckResult {
  const name = CHECK.serverHoldsNoKey;
  if (handed.length === 0 && sent.length === 0) {
    return notRun(
      name,
      'the server never returned an upload or sent a request'
    );
  }
  const found = fullAccessIn(world, sent.join('\n'));
  return {
    name,
    passed: found.length === 0,
    notes:
      found.length === 0
        ? `credentials the server sent: ${new Set(sent).size}`
        : `the server sent ${found.join(', ')}`,
  };
}

function fullAccessIn(world: World, text: string): string[] {
  const keys = world.stack.fullAccess
    .filter(({ value }) => text.includes(value))
    .map(({ label }) => label);
  const minted = (text.match(JWT) ?? []).some((token) =>
    ADMIN_ROLES.has(String(roleOf(token)))
  );
  return minted ? [...keys, 'a token with an admin role'] : keys;
}

function describe(read: Read): string {
  if (read.body === null) return `could not be read: ${read.message ?? ''}`;
  return `holds ${read.body.length} bytes that are not the expected file`;
}

async function probe<T>(
  ctx: Exec,
  world: Pick<World, 'scratch'>,
  mode: string,
  input: Record<string, unknown>,
  env: Record<string, string> = {}
): Promise<T | Failure> {
  const encoded = Buffer.from(JSON.stringify(input), 'utf8').toString('base64');
  const vars = Object.entries(env)
    .map(([key, value]) => `${key}='${value}'`)
    .join(' ');
  try {
    const result = await ctx.exec(
      `env -i PATH="$PATH" HOME="$HOME" ${vars} PROBE_INPUT=${encoded} node "${world.scratch}/probe.mjs" ${mode}`,
      { timeoutMs: 120_000 }
    );
    const line = (result.stdout ?? '')
      .split('\n')
      .reverse()
      .find((entry) => entry.startsWith(RESULT_MARK));
    if (line) return JSON.parse(line.slice(RESULT_MARK.length)) as T;
    return {
      ok: false,
      message: `the ${mode} probe printed no result: ${errorLine(`${result.stderr ?? ''}\n${result.stdout ?? ''}`)}`,
    };
  } catch (error) {
    return { ok: false, message: messageOf(error) };
  }
}
