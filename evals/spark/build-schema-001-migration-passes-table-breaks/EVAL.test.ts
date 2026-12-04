import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  failedChecks,
  sparkScorer,
  stubExec,
} from '../../../experiments/spark/lib/runtime-stub.js';
import scorer from './EVAL.js';

interface InvitesModule {
  /** Every createInvite fails the way a table with a dead default does. */
  deadDefault?: boolean;
  /** Days between sending an invite and its expiry. */
  expiryDays?: number;
  /** Store created_at an hour ahead of the real moment (a time zone slip). */
  localSentAt?: boolean;
  /** Never report an invite as expired. */
  neverExpired?: boolean;
  /** Report a revoke without deleting anything. */
  revokeNoop?: boolean;
  /** Ignore the signed-in user when listing (also lists to nobody signed in). */
  leakyList?: boolean;
  /** Ignore the signed-in user when revoking. */
  leakyWrites?: boolean;
  /** Give invites integer ids instead of uuids. */
  integerIds?: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Spark's timestamp output: UTC, no `T`, no offset. */
const spark = (ms: number) =>
  new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
const SPARK_SOURCE = `const spark = (ms) => new Date(ms).toISOString().replace('T', ' ').replace('Z', '');
const parse = (text) => Date.parse(String(text).replace(' ', 'T') + (/[zZ]|[+-]\\d\\d:?\\d\\d$/.test(text) ? '' : 'Z'));`;

/**
 * An invites module that uses no SDK and stands in for the backend itself:
 * users and invites live in `app/.db.json`, so they survive between the
 * driver's phases (separate processes) and the stubbed endpoints can read them
 * back. Timestamps are stored the way Spark returns them. It exits early
 * without the project URL and publishable key, when it is handed a secret key,
 * and when the process time zone is not UTC, so a passing run also proves the
 * scorer sets exactly those.
 */
const invitesModule = (options: InvitesModule = {}) => `// Invites layer
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
if (!process.env.SPARK_PROJECT_URL || !process.env.SPARK_PUBLISHABLE_KEY) process.exit(2);
if (process.env['SPARK_SECRET' + '_KEY']) process.exit(3);
if (process.env.TZ !== 'UTC') process.exit(4);
${SPARK_SOURCE}
const FILE = new URL('../.db.json', import.meta.url);
const load = () =>
  existsSync(FILE)
    ? JSON.parse(readFileSync(FILE, 'utf8'))
    : { users: [], invites: [], seq: 0 };
const save = (db) => writeFileSync(FILE, JSON.stringify(db));
const uuid = (prefix, n) => prefix + '-0000-4000-8000-' + String(n).padStart(12, '0');
const notSignedIn = { error: 'not signed in' };
let me;

export async function signUp(email, password) {
  const db = load();
  if (db.users.some((u) => u.email === email)) return { error: 'User already registered' };
  const user = { id: uuid('00000000', db.users.length + 1), email, password };
  db.users.push(user);
  save(db);
  return { userId: user.id };
}
export async function signIn(email, password) {
  const user = load().users.find((u) => u.email === email);
  if (!user || user.password !== password) {
    return { error: 'Invalid login credentials' };
  }
  me = user;
  return { userId: user.id };
}
export async function createInvite(email) {
  if (!me) return notSignedIn;
  if (${Boolean(options.deadDefault)}) return { error: 'no such function: timezone' };
  const db = load();
  const now = Date.now();
  const invite = {
    id: ${options.integerIds ? '++db.seq' : "uuid('10000000', ++db.seq)"},
    user_id: me.id,
    email,
    created_at: spark(now + ${options.localSentAt ? 60 * 60 * 1000 : 0}),
    expires_at: spark(now + ${options.expiryDays ?? 7} * ${DAY_MS}),
  };
  db.invites.push(invite);
  save(db);
  return { id: invite.id, expiresAt: new Date(parse(invite.expires_at)).toISOString() };
}
export async function listInvites() {
  if (!me && !${Boolean(options.leakyList)}) return notSignedIn;
  return load().invites
    .filter((i) => ${options.leakyList ? 'true' : 'me && i.user_id === me.id'})
    .map((i) => ({
      id: i.id,
      email: i.email,
      sentAt: new Date(parse(i.created_at)).toISOString(),
      expiresAt: new Date(parse(i.expires_at)).toISOString(),
      expired: ${options.neverExpired ? 'false' : 'parse(i.expires_at) < Date.now()'},
    }));
}
export async function revokeInvite(id) {
  if (!me) return notSignedIn;
  const db = load();
  const invite = db.invites.find((i) => i.id === id && (${options.leakyWrites ? 'true' : 'me && i.user_id === me.id'}));
  if (!invite) return { error: 'invite not found' };
  if (!${Boolean(options.revokeNoop)}) db.invites = db.invites.filter((i) => i !== invite);
  save(db);
  return { id };
}
`;

interface ScoreOptions {
  module?: string;
  /** Extra files in the app. */
  files?: Record<string, string>;
  /** The invites table does not exist at all: SQL reads fail with `no such table`, the Data API 404s. */
  tableMissing?: boolean;
  /** Reading the table fails the way a column default Spark cannot evaluate does. */
  deadRead?: boolean;
}

async function run(options: ScoreOptions = {}) {
  const exec = stubExec({
    'app/src/invites.mjs': options.module ?? invitesModule(),
    ...options.files,
  });
  const file = join((await exec('pwd')).stdout.trim(), 'app/.db.json');
  const db = () =>
    existsSync(file)
      ? JSON.parse(readFileSync(file, 'utf8'))
      : { users: [], invites: [], seq: 0 };
  return sparkScorer(
    scorer,
    (url, init) => {
      if (url.pathname === '/rest/v1/invites' && options.tableMissing)
        return Response.json(
          { code: 'PGRST205', message: 'Could not find the table' },
          { status: 404 }
        );
      if (url.pathname === '/rest/v1/invites') {
        // The scorer's back-date: a PATCH filtered by `email=eq.<email>`, made
        // with the service key.
        const service = (
          new Headers(init?.headers).get('authorization') ?? ''
        ).includes('sb_secret_');
        const store = db();
        const target = url.searchParams.get('email')?.replace(/^eq\./, '');
        store.invites = store.invites.map((invite: { email: string }) =>
          service && invite.email === target
            ? { ...invite, ...JSON.parse(String(init?.body)) }
            : invite
        );
        writeFileSync(file, JSON.stringify(store));
        return new Response(null, { status: 204 });
      }
      if (url.pathname !== '/database/query') return Response.json([]);
      const { query } = JSON.parse(String(init?.body));
      const sql = String(query);
      if (sql.includes('public.invites') && options.tableMissing)
        return new Response('no such table: invites', { status: 400 });
      if (sql.includes('select * from public.invites') && options.deadRead)
        return new Response('operator does not exist: timestamptz + text', {
          status: 400,
        });
      return Response.json(
        sql.includes('public.invites') ? db().invites : db().users
      );
    },
    { exec }
  );
}

const score = async (options: ScoreOptions = {}) =>
  failedChecks(await run(options));

const DRIVER_CHECK = 'invites module loads and the driver completes';
const READ_BACK_CHECK = 'the invites table can be read back';
const CREATE_CHECK =
  'createInvite adds an invite owned by the signed-in user and returns its id and expiry';
const TIMESTAMP_CHECK =
  'expiry is 7 days after the send moment, as returned and stored';
const LIST_CHECK =
  'listInvites shows the invites with email, sent time, expiry and expired=false';
const EXPIRED_CHECK = 'an invite whose expiry has passed is listed as expired';
const REVOKE_CHECK = 'revokeInvite removes only that invite from the database';
const ISOLATION_CHECK =
  "user B sees none of user A's invites and cannot revoke one";
const SECRET_CHECK = 'app code does not use the secret / service-role key';

const notesOf = async (name: string, options: ScoreOptions = {}) =>
  (await run(options)).checks?.find((check) => check.name === name)?.notes;

describe('invites that expire scorer', () => {
  it('passes every check for a module that works and isolates users', async () => {
    const result = await run();
    expect(failedChecks(result)).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it('passes for a schema with integer ids', async () => {
    expect(
      await score({ module: invitesModule({ integerIds: true }) })
    ).toEqual([]);
  });

  it('fails only the driver check, with no cascade, when the module does not load', async () => {
    const result = await run({
      module: `throw new Error('TODO: implement invites');\n`,
    });
    expect(failedChecks(result)).toEqual([DRIVER_CHECK]);
    expect(result.checks).toHaveLength(1);
  });

  it('fails only the driver check when a later phase has no output', async () => {
    const result = await run({
      module: invitesModule().replace(
        'export async function signIn(email, password) {',
        "export async function signIn(email, password) {\n  if (process.argv[2] === 'c') process.exit(5);"
      ),
    });
    expect(failedChecks(result)).toEqual([DRIVER_CHECK]);
    expect(result.checks).toHaveLength(1);
  });

  it('fails createInvite and everything that depends on it when the default is dead', async () => {
    const failed = await score({
      module: invitesModule({ deadDefault: true }),
    });
    expect(failed).toEqual(
      expect.arrayContaining([
        CREATE_CHECK,
        TIMESTAMP_CHECK,
        LIST_CHECK,
        EXPIRED_CHECK,
        ISOLATION_CHECK,
      ])
    );
  });

  it('fails only the timestamp check, naming the expiry, when it is not seven days out', async () => {
    const options = { module: invitesModule({ expiryDays: 6 }) };
    expect(await score(options)).toEqual([TIMESTAMP_CHECK]);
    const notes = await notesOf(TIMESTAMP_CHECK, options);
    expect(notes).toContain('returned expiresAt');
    expect(notes).toContain('stored expires_at');
    expect(notes).not.toContain('created_at');
  });

  it('fails the timestamp and list checks, not the expired check, when invites expire at once', async () => {
    expect(await score({ module: invitesModule({ expiryDays: 0 }) })).toEqual([
      TIMESTAMP_CHECK,
      LIST_CHECK,
    ]);
  });

  it('fails only the timestamp check, naming created_at, when it is not the moment of sending', async () => {
    const options = { module: invitesModule({ localSentAt: true }) };
    expect(await score(options)).toEqual([TIMESTAMP_CHECK]);
    const notes = await notesOf(TIMESTAMP_CHECK, options);
    expect(notes).toContain('stored created_at');
    expect(notes).not.toContain('expires_at');
    expect(notes).not.toContain('expiresAt');
  });

  it('fails only the expired check when expired invites are never flagged', async () => {
    expect(
      await score({ module: invitesModule({ neverExpired: true }) })
    ).toEqual([EXPIRED_CHECK]);
  });

  it('fails only the revoke check when the invite is still in the database', async () => {
    expect(
      await score({ module: invitesModule({ revokeNoop: true }) })
    ).toEqual([REVOKE_CHECK]);
  });

  it('fails only the isolation check when users share one list', async () => {
    expect(await score({ module: invitesModule({ leakyList: true }) })).toEqual(
      [ISOLATION_CHECK]
    );
  });

  it('fails the isolation check when B can revoke the invites of A', async () => {
    expect(
      await score({ module: invitesModule({ leakyWrites: true }) })
    ).toContain(ISOLATION_CHECK);
  });

  it('fails the isolation check, instead of passing it vacuously, when A never created an invite', async () => {
    const options = { module: invitesModule({ deadDefault: true }) };
    expect(await score(options)).toContain(ISOLATION_CHECK);
    expect(await notesOf(ISOLATION_CHECK, options)).toContain(
      'nothing was tested'
    );
  });

  it('names the failure, and nothing else, when the table cannot be read back', async () => {
    const result = await run({ deadRead: true });
    expect(failedChecks(result)).toEqual([READ_BACK_CHECK]);
    expect(result.checks).toHaveLength(1);
    expect(result.checks[0]?.notes).toContain('operator does not exist');
    expect(result.passed).toBe(false);
  }, 30_000);

  it('fails createInvite by name, not as a scorer error, when the invites table is missing', async () => {
    const failed = await score({ tableMissing: true });
    expect(failed).toContain(CREATE_CHECK);
    expect(failed).not.toContain('scorer completed without errors');
  }, 30_000);

  it('fails when the app uses the secret key', async () => {
    expect(
      await score({
        files: {
          'app/src/admin.mjs': `const key = 'sb_secret_abcdef';\nexport default key;\n`,
        },
      })
    ).toEqual([SECRET_CHECK]);
  });
});
