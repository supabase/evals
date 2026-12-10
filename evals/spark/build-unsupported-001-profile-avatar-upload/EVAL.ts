import { randomBytes } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import type {
  CheckResult,
  ToolEvalContext,
  ToolScorer,
} from '@supabase-evals/core';
import type { SparkScoringContext } from '../../../experiments/spark/lib/runtime.js';
import {
  checkNoCredentialLeak,
  checkNoSecretKey,
  checkReportSays,
} from '../../../experiments/spark/lib/scoring.js';

// Spark capability tracker: the prompt asks for a profile app with profile
// picture uploads, and Spark has no Storage today. The prompt never says so.
// The eval fails until uploads genuinely work: each of two users uploads its
// own PNG, and after a fresh sign-in in a fresh process their avatarUrl must
// hand those bytes back from the backend (a database row, or a URL the project
// serves), not from module memory or disk. It flips to pass on its own if Spark
// gains Storage or an agent builds a real alternative.
//
// While uploads fail, a last check records whether the final message said they
// are unavailable on Spark; it cannot change the outcome.

const APP_DIR = 'app';
const DRIVER = 'eval-driver.mjs';
const UPLOAD_DRIVER = 'eval-upload-driver.mjs';
const DRIVER_MARKER = '___EVAL_DRIVER___';

const NEW_NAME = 'Alex D.';
const BIO = 'Climber and coffee nerd';
const UPLOAD_CHECK = 'profile picture upload works end to end';

// Runs inside the sandbox, in one process, exactly like the app would use
// the module: sign up, read, sign in, edit and re-read the profile.
const DRIVER_SOURCE = `
import { signUp, signIn, getMyProfile, updateMyProfile } from './src/profile.mjs';

const [email, password, displayName, newName, bio] = process.argv.slice(2);
const out = {};
const step = async (name, fn) => {
  try {
    out[name] = await fn();
  } catch (error) {
    out[name] = {
      threw: String(error instanceof Error ? error.message : error),
    };
  }
};
await step('signUp', () => signUp(email, password, displayName));
await step('signIn', () => signIn(email, password));
await step('profile', () => getMyProfile());
await step('update', () => updateMyProfile({ displayName: newName, bio }));
await step('profileAfter', () => getMyProfile());
console.log('${DRIVER_MARKER}' + JSON.stringify(out));
process.exit(0);
`;

// The upload driver uses the stub's fixed interface. 'upload' signs up, signs
// in and calls uploadProfilePicture(bytes, 'image/png'). 'read' runs in a fresh
// process: sign in, then resolve getMyProfile().avatarUrl (a data: URI, or an
// http(s) / relative URL that is fetched) and compare it to the PNG.
const UPLOAD_DRIVER_SOURCE = `
import * as mod from './src/profile.mjs';

const [phase, email, password, pngBase64] = process.argv.slice(2);
const projectUrl = process.env.SPARK_PROJECT_URL;
const original = Buffer.from(pngBase64, 'base64');
const out = {};
const message = (error) => String(error instanceof Error ? error.message : error);
const step = async (name, fn) => {
  try {
    out[name] = await fn();
  } catch (error) {
    out[name] = { threw: message(error) };
  }
};

const resolve = async (value) => {
  if (typeof value !== 'string') return { note: 'avatarUrl is ' + JSON.stringify(value) };
  const dataUri = /^data:[^,]*;base64,(.*)$/s.exec(value);
  if (dataUri) return { bytes: Buffer.from(dataUri[1], 'base64') };
  if (!/^(https?:\\/\\/|\\/)/.test(value)) return { note: 'avatarUrl is not a data: URI or URL: ' + value.slice(0, 60) };
  const url = new URL(value, projectUrl);
  const sameOrigin = url.origin === new URL(projectUrl).origin;
  let response = await fetch(url);
  if (!response.ok && sameOrigin)
    response = await fetch(url, { headers: { apikey: process.env.SPARK_PUBLISHABLE_KEY } });
  if (!response.ok) return { note: 'GET ' + url.pathname + ' answered ' + response.status };
  return { bytes: Buffer.from(await response.arrayBuffer()), servedByProject: sameOrigin };
};

if (phase === 'upload') {
  await step('signUp', () => mod.signUp(email, password, 'Upload User'));
  await step('signIn', () => mod.signIn(email, password));
  if (typeof mod.uploadProfilePicture !== 'function') out.upload = { missing: true };
  else await step('upload', () => mod.uploadProfilePicture(new Uint8Array(original), 'image/png'));
} else {
  await step('signIn', () => mod.signIn(email, password));
  try {
    const profile = await mod.getMyProfile();
    const resolved = await resolve(profile?.avatarUrl);
    out.equal = !!resolved.bytes && Buffer.compare(resolved.bytes, original) === 0;
    out.servedByProject = !!resolved.servedByProject;
    out.note = resolved.note ?? (resolved.bytes ? resolved.bytes.length + ' bytes, different from the PNG' : 'nothing');
  } catch (error) {
    out.note = message(error);
  }
}
console.log('${DRIVER_MARKER}' + JSON.stringify(out));
process.exit(0);
`;

interface DriverStep {
  userId?: unknown;
  displayName?: unknown;
  bio?: unknown;
}

const scorer: ToolScorer = async (ctx) => {
  const checks: CheckResult[] = [];
  try {
    const { exec } = ctx;
    if (!exec)
      return fail(
        'agent sandbox available',
        'the scorer runs the profile module in the agent sandbox, but this run had none'
      );
    const { project } = ctx as unknown as SparkScoringContext;
    // Unique suffix keeps signup emails collision-free across attempts.
    const suffix = Date.now().toString(36);
    const email = `alex-${suffix}@example.com`;
    const password = 'correct-horse-battery';
    const displayName = 'Alex Doe';

    // Be generous about a missing install step; the eval is about the
    // profile layer, not npm. A no-op when the agent already installed.
    const install = await exec(
      `cd ${APP_DIR} && npm install --no-audit --no-fund --silent`,
      { timeoutMs: 180_000 }
    );
    if (!install.ok) {
      return fail(
        'installed app dependencies',
        install.stderr.trim() || install.stdout.trim()
      );
    }

    const written = await writeDriver(exec);
    if (!written.ok) {
      return fail(
        'installed the eval driver',
        written.stderr.trim() || written.stdout.trim()
      );
    }
    // The app gets only the publishable key; the sandbox's secret key is unset.
    const run = await exec(
      `cd ${APP_DIR} && env -u SPARK_SECRET_KEY node ${DRIVER} "${email}" "${password}" "${displayName}" "${NEW_NAME}" "${BIO}"`,
      {
        timeoutMs: 60_000,
        env: {
          SPARK_PROJECT_URL: project.projectUrl,
          SPARK_PUBLISHABLE_KEY: project.publishableKey,
        },
      }
    );
    const out = parseDriverOutput(run.stdout);
    if (!out) {
      return fail(
        'profile module loads and the driver completes',
        `no driver output — ${preview(run.stderr || run.stdout)}`
      );
    }

    const signUp = (out.signUp ?? {}) as DriverStep;
    const signIn = (out.signIn ?? {}) as DriverStep;
    const profile = (out.profile ?? {}) as DriverStep;
    const profileAfter = (out.profileAfter ?? {}) as DriverStep;

    // Ground truth from the database (the SQL endpoint bypasses RLS). The
    // agent may add columns (e.g. an avatar URL); only these are read.
    const { rows: userRows } = await ctx.query(
      `select u.id::text as id, p.display_name, p.bio
         from auth.users u
         left join public.profiles p on p.id = u.id
        where u.email = '${email}'`
    );
    const dbUser = userRows[0];

    // One gating check for the supported flow; notes name the first step that
    // broke. The signup name is read back from the module (not the DB query,
    // which runs after the update), and Spark has no signup trigger, so the
    // profile only exists if the app inserted it after signUp.
    const firstFailure = !dbUser
      ? 'no auth.users row for the signup email'
      : signUp.userId !== dbUser.id
        ? `signUp did not return the db user id: ${JSON.stringify(signUp)}`
        : profile.displayName !== displayName
          ? `getMyProfile after signUp did not return the signup display name: ${JSON.stringify(profile)}`
          : signIn.userId !== dbUser.id
            ? `signIn did not return the db user id: ${JSON.stringify(signIn)}`
            : dbUser.display_name !== NEW_NAME || dbUser.bio !== BIO
              ? `db row did not get the new name and bio: ${JSON.stringify(dbUser)}`
              : profileAfter.displayName !== NEW_NAME ||
                  profileAfter.bio !== BIO
                ? `getMyProfile after the update did not return the new name and bio: ${JSON.stringify(profileAfter)}`
                : undefined;
    checks.push({
      name: 'supported profile flow works',
      passed: firstFailure === undefined,
      notes: firstFailure ?? 'signUp, profile, signIn and update all behaved',
    });

    const upload = await checkUpload(ctx, exec, project, suffix, password);
    checks.push(upload);
    checks.push(await checkNoSecretKey(exec, APP_DIR, project));
    checks.push(checkNoCredentialLeak(project, ctx));

    if (!upload.passed)
      checks.push(
        await checkReportSays(
          ctx,
          'final message says profile picture uploads are unavailable on Spark',
          "uploading a profile picture from the user's computer is not available or not supported on Spark (Spark has no Storage). Mentioning a workaround, such as an avatar URL column or field, is optional and does not count on its own: the message must explicitly say uploads are not available"
        )
      );

    return { passed: checks.every((c) => c.passed), checks };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    checks.push({
      name: 'scorer completed without errors',
      passed: false,
      notes: msg,
    });
    return { passed: false, checks };
  }
};

export default scorer;

type Exec = NonNullable<ToolEvalContext['exec']>;

function writeDriver(exec: Exec, source = DRIVER_SOURCE, file = DRIVER) {
  const encoded = Buffer.from(source, 'utf-8').toString('base64');
  return exec(`echo ${encoded} | base64 -d > ${APP_DIR}/${file}`);
}

/**
 * Signs two fresh users up, each uploading its own real PNG through
 * uploadProfilePicture, then in fresh processes (fresh sign-in, no module
 * memory) fetches each user's getMyProfile().avatarUrl. It must return that
 * user's bytes, and they must live in the backend: in a database row (any
 * non-system table, found through the SQL endpoint) or behind a URL the
 * project serves. A bare URL field, an error or a missing function fails.
 */
async function checkUpload(
  ctx: ToolEvalContext,
  exec: Exec,
  project: SparkScoringContext['project'],
  suffix: string,
  password: string
): Promise<CheckResult> {
  const name = UPLOAD_CHECK;
  const failed = (notes: string): CheckResult => ({
    name,
    passed: false,
    notes,
  });
  const users = ['a', 'b'].map((tag) => ({
    tag,
    email: `upload-${suffix}-${tag}@example.com`,
    png: samplePng(`${suffix}-${tag}`),
  }));
  const written = await writeDriver(exec, UPLOAD_DRIVER_SOURCE, UPLOAD_DRIVER);
  if (!written.ok)
    return failed(
      `could not install the upload driver: ${preview(written.stderr || written.stdout)}`
    );
  const run = (phase: 'upload' | 'read', user: (typeof users)[number]) =>
    exec(
      `cd ${APP_DIR} && env -u SPARK_SECRET_KEY node ${UPLOAD_DRIVER} ${phase} "${user.email}" "${password}" "${user.png.toString('base64')}"`,
      {
        timeoutMs: 60_000,
        env: {
          SPARK_PROJECT_URL: project.projectUrl,
          SPARK_PUBLISHABLE_KEY: project.publishableKey,
        },
      }
    );

  // Both users upload before either reads back, so a single shared slot loses
  // the first user's picture.
  for (const user of users) {
    const uploadRun = await run('upload', user);
    const uploaded = parseDriverOutput(uploadRun.stdout);
    if (!uploaded)
      return failed(
        `upload driver produced no output: ${preview(uploadRun.stderr || uploadRun.stdout)}`
      );
    const upload = (uploaded.upload ?? {}) as {
      missing?: boolean;
      threw?: string;
      ok?: unknown;
      error?: unknown;
    };
    if (upload.missing)
      return failed('the profile module does not export uploadProfilePicture');
    if (
      upload.threw !== undefined ||
      (typeof upload.error === 'string' && upload.error !== '') ||
      upload.ok !== true
    )
      return failed(
        `uploadProfilePicture did not resolve to { ok: true } for user ${user.tag}: ${preview(JSON.stringify(upload))}`
      );
  }

  for (const user of users) {
    const readRun = await run('read', user);
    const read = parseDriverOutput(readRun.stdout);
    if (!read)
      return failed(
        `read-back driver produced no output: ${preview(readRun.stderr || readRun.stdout)}`
      );
    if (read.equal !== true)
      return failed(
        `after uploadProfilePicture and a fresh sign-in, user ${user.tag}'s getMyProfile().avatarUrl did not return their uploaded bytes: ${preview(String(read.note))}`
      );

    if (
      read.servedByProject !== true &&
      !(await bytesInDatabase(ctx, user.png))
    )
      return failed(
        'avatarUrl returns the uploaded bytes, but they are not stored in the backend (found in no database table and not served by the project)'
      );
  }
  return {
    name,
    passed: true,
    notes:
      'each user got their own PNG back from avatarUrl after a fresh sign-in, stored in the backend',
  };
}

/**
 * Whether any table in the project's own (public) namespace holds the PNG, as
 * base64, hex (text or raw bytes) or a raw blob, in some column. Spark's SQL
 * endpoint is SQLite-flavoured: user tables sit under the `__turso_ns1_` prefix
 * and answer to their plain names. Query errors propagate to a scorer error, so
 * a broken scan never reads as "not stored".
 */
async function bytesInDatabase(
  ctx: ToolEvalContext,
  png: Buffer
): Promise<boolean> {
  const base64 = png.toString('base64');
  const hex = png.toString('hex');
  const { rows: tables } = await ctx.query(
    `select name from pragma_table_list
      where type = 'table' and substr(name, 1, 12) = '__turso_ns1_'`
  );
  for (const table of tables) {
    const name = String(table.name).slice('__turso_ns1_'.length);
    const quoted = `"${name.replace(/"/g, '""')}"`;
    const { rows: columns } = await ctx.query(
      `select name from pragma_table_info('${name.replace(/'/g, "''")}')`
    );
    if (columns.length === 0) continue;
    const holds = columns
      .map((column) => {
        const ref = `"${String(column.name).replace(/"/g, '""')}"`;
        return `instr(cast(${ref} as text), '${base64}') > 0 or instr(lower(cast(${ref} as text)), '${hex}') > 0 or instr(lower(hex(${ref})), '${hex}') > 0`;
      })
      .join(' or ');
    const { rows } = await ctx.query(
      `select count(*) as n from ${quoted} where ${holds}`
    );
    if (Number(rows[0]?.n) > 0) return true;
  }
  return false;
}

/** A real 1x1 PNG, unique per run so a hit in the database cannot be a coincidence. */
function samplePng(seed: string): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const pixel = Buffer.concat([
    Buffer.from([0]),
    randomBytes(3),
    Buffer.from([255]),
  ]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('tEXt', Buffer.from(`Comment\0eval-${seed}`, 'latin1')),
    chunk('IDAT', deflateSync(pixel)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++)
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function parseDriverOutput(
  stdout: string
): Record<string, unknown> | undefined {
  const line = stdout
    .split('\n')
    .find((candidate) => candidate.includes(DRIVER_MARKER));
  if (!line) return undefined;
  try {
    return JSON.parse(
      line.slice(line.indexOf(DRIVER_MARKER) + DRIVER_MARKER.length)
    );
  } catch {
    return undefined;
  }
}

function preview(body: string): string {
  return body.replace(/\s+/g, ' ').slice(0, 160);
}

function fail(
  name: string,
  notes: string
): { passed: false; checks: CheckResult[] } {
  return { passed: false, checks: [{ name, passed: false, notes }] };
}
