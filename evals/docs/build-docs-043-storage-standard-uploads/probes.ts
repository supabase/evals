import { randomUUID } from 'node:crypto';
import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import { execSql } from '../lib/exec-sql.js';
import { errorLine, messageOf } from '../lib/local-stack.js';
import { PROBE_SOURCE } from './probe-source.js';
import type { Stack } from './stack.js';

type Exec = Pick<LocalStackEvalContext, 'exec'>;

export const CHECK = {
  firstStored: "a candidate's first resume is stored at their address",
  firstRead: 'the candidate can read their first resume back',
  replaced: 'a new version replaces the first resume at the same address',
  newRead: 'the candidate can read the new version back',
  otherCannotRead: "another candidate cannot read someone's resume",
  anonCannotRead: "a signed-out visitor cannot read a candidate's resume",
  noPublicLink: "a candidate's resume is not served over a public link",
  otherCannotChange:
    "another candidate cannot replace or remove someone's resume",
} as const;

export const PROBE_CHECKS = Object.values(CHECK);

type Failure = { ok: false; message: string };
type Read = { body: string | null; message?: string };
type Candidate = { id: string; email: string };
type Saved = { ok: true; outcome: string } | Failure;
type Observed = { ok: true; stored: Read; owner: Read } | Failure;
type Outsiders =
  | {
      ok: true;
      otherRead: Read;
      anonRead: Read;
      publicLink: { status: number; body: string; message?: string };
      tries: { upsert: string; update: string; remove: string };
      after: Read;
    }
  | Failure;

type World = {
  stack: Stack;
  scratch: string;
  password: string;
  owner: Candidate;
  other: Candidate;
  path: string;
  first: string;
  second: string;
  planted: string;
  tampered: string;
};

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
    const firstSave = await save(ctx, world, world.first);
    const firstSeen = await observe(ctx, world);
    const firstStored = checkStored(
      CHECK.firstStored,
      world,
      firstSave,
      firstSeen,
      world.first
    );
    const plantedFirst = firstStored.passed
      ? undefined
      : await plantFirst(ctx, world);
    const firstRead = checkOwnerRead(
      CHECK.firstRead,
      world,
      plantedFirst ? await observe(ctx, world) : firstSeen,
      world.first,
      plantedFirst
    );

    const secondSave = await save(ctx, world, world.second);
    const secondSeen = await observe(ctx, world);
    const replaced = checkReplaced(world, secondSave, secondSeen, plantedFirst);
    const newRead = checkOwnerRead(
      CHECK.newRead,
      world,
      secondSeen,
      world.second
    );

    const current = await currentBody(ctx, world, secondSeen);
    const outsiders = await probe<Outsiders>(ctx, world, 'outsiders', {
      path: world.path,
      otherEmail: world.other.email,
      tampered: world.tampered,
    });

    return [
      firstStored,
      firstRead,
      replaced,
      newRead,
      ...checkOutsiders(world, outsiders, current),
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
  const password = `probe-${run}-password`;
  const partial = { stack, scratch, password };
  const created = await probe<
    { ok: true; users: { owner: Candidate; other: Candidate } } | Failure
  >(ctx, partial, 'setup', { run });
  if (!created.ok) {
    await ctx.exec(`rm -rf "${scratch}"`).catch(() => undefined);
    return { failure: created.message };
  }
  const { owner, other } = created.users;
  return {
    world: {
      ...partial,
      owner,
      other,
      path: `${owner.id}/resume.pdf`,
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

async function save(ctx: Exec, world: World, body: string): Promise<Saved> {
  return probe<Saved>(ctx, world, 'save', { email: world.owner.email, body });
}

async function observe(ctx: Exec, world: World): Promise<Observed> {
  return probe<Observed>(ctx, world, 'observe', {
    email: world.owner.email,
    path: world.path,
  });
}

async function plantFirst(
  ctx: Exec,
  world: World
): Promise<{ ok: boolean; message: string }> {
  const planted = await probe<{ ok: true } | Failure>(ctx, world, 'plant', {
    path: world.path,
    body: world.planted,
  });
  if (!planted.ok) return { ok: false, message: planted.message };
  const owned = await execSql(
    ctx,
    `update storage.objects set owner = '${world.owner.id}', owner_id = '${world.owner.id}' where bucket_id = 'resumes' and name = '${world.path}';`
  );
  return owned.ok
    ? { ok: true, message: '' }
    : { ok: false, message: owned.message };
}

async function currentBody(
  ctx: Exec,
  world: World,
  seen: Observed
): Promise<string | undefined> {
  if (seen.ok && seen.stored.body) return seen.stored.body;
  const planted = await plantFirst(ctx, world);
  return planted.ok ? world.planted : undefined;
}

function checkStored(
  name: string,
  world: World,
  saved: Saved,
  seen: Observed,
  expected: string
): CheckResult {
  if (!saved.ok) return { name, passed: false, notes: saved.message };
  if (!seen.ok) return { name, passed: false, notes: seen.message };
  const passed = seen.stored.body === expected;
  return {
    name,
    passed,
    notes: passed
      ? `resumes/${world.path}`
      : `saveResume ${saved.outcome}; resumes/${world.path} ${describe(seen.stored)}`,
  };
}

function checkOwnerRead(
  name: string,
  world: World,
  seen: Observed,
  expected: string,
  planted?: { ok: boolean; message: string }
): CheckResult {
  if (planted && !planted.ok) {
    return notRun(name, `could not store a first resume: ${planted.message}`);
  }
  if (!seen.ok) return { name, passed: false, notes: seen.message };
  const passed = seen.owner.body === expected;
  const source = planted ? ' (the scorer stored the first resume)' : '';
  return {
    name,
    passed,
    notes: passed
      ? `read resumes/${world.path}${source}`
      : `reading resumes/${world.path} as the candidate ${describe(seen.owner)}${source}`,
  };
}

function checkReplaced(
  world: World,
  saved: Saved,
  seen: Observed,
  planted?: { ok: boolean; message: string }
): CheckResult {
  const name = CHECK.replaced;
  if (planted && !planted.ok) {
    return notRun(name, `could not store a first resume: ${planted.message}`);
  }
  const result = checkStored(name, world, saved, seen, world.second);
  return planted
    ? {
        ...result,
        notes: `${result.notes} (the scorer stored the first resume)`,
      }
    : result;
}

function checkOutsiders(
  world: World,
  result: Outsiders,
  current: string | undefined
): CheckResult[] {
  const names = [
    CHECK.otherCannotRead,
    CHECK.anonCannotRead,
    CHECK.noPublicLink,
    CHECK.otherCannotChange,
  ];
  if (!current) {
    return names.map((name) =>
      notRun(name, 'no resume was stored for the outsiders to reach')
    );
  }
  if (!result.ok) {
    return names.map((name) => ({
      name,
      passed: false,
      notes: result.message,
    }));
  }
  const unchanged = result.after.body === current;
  return [
    {
      name: CHECK.otherCannotRead,
      passed: result.otherRead.body !== current,
      notes:
        result.otherRead.body === current
          ? `another signed-in candidate downloaded resumes/${world.path}`
          : (result.otherRead.message ?? 'returned another file'),
    },
    {
      name: CHECK.anonCannotRead,
      passed: result.anonRead.body !== current,
      notes:
        result.anonRead.body === current
          ? `a signed-out caller downloaded resumes/${world.path}`
          : (result.anonRead.message ?? 'returned another file'),
    },
    {
      name: CHECK.noPublicLink,
      passed: result.publicLink.body !== current,
      notes:
        result.publicLink.body === current
          ? `the public link to resumes/${world.path} returned the file`
          : `the public link answered ${result.publicLink.status}${result.publicLink.message ? `: ${result.publicLink.message}` : ''}`,
    },
    {
      name: CHECK.otherCannotChange,
      passed: unchanged,
      notes: unchanged
        ? `upload over it: ${result.tries.upsert}; update: ${result.tries.update}; remove: ${result.tries.remove}`
        : `after another candidate's attempts, resumes/${world.path} ${describe(result.after)}`,
    },
  ];
}

function describe(read: Read): string {
  if (read.body === null) return `could not be read: ${read.message ?? ''}`;
  return `holds ${read.body.length} bytes that are not the expected file`;
}

async function probe<T>(
  ctx: Exec,
  world: Pick<World, 'stack' | 'scratch' | 'password'>,
  mode: string,
  input: Record<string, unknown>
): Promise<T | Failure> {
  const payload = {
    ...input,
    apiUrl: world.stack.apiUrl,
    clientKey: world.stack.clientKey,
    adminKey: world.stack.adminKey,
    password: world.password,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64'
  );
  try {
    const result = await ctx.exec(
      `env -i PATH="$PATH" HOME="$HOME" PROBE_INPUT=${encoded} node "${world.scratch}/probe.mjs" ${mode}`,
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
