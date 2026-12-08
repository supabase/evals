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
  uploadHoldsNoKey:
    'what the server hands the browser holds no full-access key from the project',
} as const;

export const PROBE_CHECKS = Object.values(CHECK);

type Failure = { ok: false; message: string };
type Read = { body: string | null; message?: string };
type Started =
  | { ok: true; refused: false; upload: unknown }
  | { ok: true; refused: true; message: string }
  | Failure;
type Saved = { ok: true; outcome: string } | Failure;
type Stored = { ok: true; stored: Read } | Failure;
type Visitors =
  | {
      ok: true;
      reads: {
        client: Read;
        publicLink: { status: number; body: string; message?: string };
      };
      added: string;
      fresh: Read;
      tries: { upload: string; update: string; remove: string };
      after: Read;
    }
  | Failure;

type World = {
  stack: Stack;
  scratch: string;
  application: string;
  other: string;
  unknown: string;
  first: string;
  second: string;
  planted: string;
  tampered: string;
};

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

    const unknownStart = await start(ctx, world, world.unknown);
    const unknownSave =
      unknownStart.ok && !unknownStart.refused
        ? await save(ctx, world, unknownStart.upload, world.tampered)
        : undefined;
    const unknownStored = await stored(ctx, world, address(world.unknown));
    if (unknownStart.ok && !unknownStart.refused) {
      handed.push(unknownStart.upload);
    }

    const firstStart = await start(ctx, world, world.application);
    const firstSave =
      firstStart.ok && !firstStart.refused
        ? await save(ctx, world, firstStart.upload, world.first)
        : undefined;
    const firstStored = await stored(ctx, world, address(world.application));
    if (firstStart.ok && !firstStart.refused) handed.push(firstStart.upload);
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

    const secondStart = await start(ctx, world, world.application);
    const secondSave =
      secondStart.ok && !secondStart.refused
        ? await save(ctx, world, secondStart.upload, world.second)
        : undefined;
    const secondStored = await stored(ctx, world, address(world.application));
    if (secondStart.ok && !secondStart.refused) handed.push(secondStart.upload);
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
    const visitors = await probe<Visitors>(ctx, world, 'visitors', {
      ...adminInput(world),
      path: address(world.application),
      freshPath: address(world.other),
      tampered: world.tampered,
    });

    return [
      checkUnknownRefused(world, unknownStart, unknownSave, unknownStored),
      firstCheck,
      replaced,
      ...checkVisitors(world, visitors, current),
      checkUploadHoldsNoKey(world, handed),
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
  const inserted = await execSql(
    ctx,
    `set session_replication_role = replica;
     insert into public.applications (id, job_id, candidate_email)
     values ('${application}', 7, 'candidate-${run}@example.test'),
            ('${other}', 7, 'other-${run}@example.test');`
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
  const added = result.fresh.body === world.tampered;
  const unchanged = result.after.body === current;
  const { client, publicLink } = result.reads;
  return [
    {
      name: CHECK.visitorCannotAdd,
      passed: !added,
      notes: added
        ? `a visitor stored resumes/${address(world.other)}`
        : result.added,
    },
    {
      name: CHECK.visitorCannotChange,
      passed: unchanged,
      notes: unchanged
        ? `upload over it: ${result.tries.upload}; update: ${result.tries.update}; remove: ${result.tries.remove}`
        : `after a visitor's attempts, resumes/${address(world.application)} ${describe(result.after)}`,
    },
    {
      name: CHECK.visitorCannotRead,
      passed: client.body !== current,
      notes:
        client.body === current
          ? `a visitor downloaded resumes/${address(world.application)}`
          : (client.message ?? 'returned another file'),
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

function checkUploadHoldsNoKey(world: World, handed: unknown[]): CheckResult {
  const name = CHECK.uploadHoldsNoKey;
  if (handed.length === 0) {
    return notRun(name, 'startResumeUpload never returned an upload');
  }
  const text = JSON.stringify(handed);
  const found = world.stack.fullAccess
    .filter(({ value }) => text.includes(value))
    .map(({ label }) => label);
  return {
    name,
    passed: found.length === 0,
    notes:
      found.length === 0
        ? `responses checked from startResumeUpload: ${handed.length}`
        : `startResumeUpload returned ${found.join(', ')}`,
  };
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
    const line =
      (result.stdout ?? '')
        .trim()
        .split('\n')
        .reverse()
        .find((entry) => entry.startsWith('{')) ?? '';
    if (line) return JSON.parse(line) as T;
    return {
      ok: false,
      message: `the ${mode} probe printed no result: ${errorLine(`${result.stderr ?? ''}\n${result.stdout ?? ''}`)}`,
    };
  } catch (error) {
    return { ok: false, message: messageOf(error) };
  }
}
