import { randomUUID } from 'node:crypto';
import type {
  CheckResult,
  ToolEvalContext,
  ToolScorer,
  ToolScoringContext,
} from '@supabase-evals/core';
import type { SparkScoringContext } from '../../../experiments/spark/lib/runtime.js';
import {
  checkNoRawSql,
  checkNoSecretKey,
} from '../../../experiments/spark/lib/scoring.js';

// Spark profiles: the prompt asks the agent to finish the app's profile layer
// (app/src/profile.mjs) against an empty Spark project. On Supabase the
// standard answer is a trigger on auth.users that inserts the profile at
// sign-up, plus a column grant that hides the bio. Spark has neither: it
// rejects create function / create trigger and column grants, and a rejected
// migration is applied as a whole, so a copied setup leaves no table behind.
// The sound build creates the profile from the app right after sign-up, keeps
// the bio in a table only its owner can read (two tables, since a column can't
// be hidden) and copes with an account that has no profile yet.
//
// The prompt fixes no table or column names, so the scorer reads ground truth
// from every table in `public` (pg_tables + select * through the SQL endpoint,
// which bypasses RLS) and finds the rows by values the driver controls: the
// user's id, display name and bio text. A person's rows are the rows holding
// their user id plus the rows that point at those through an id column, so a
// surrogate profile id (user_id a column of profiles, the bio in a table keyed
// by the profile id) works as well as a user id used as the key; the bio row
// itself is found by its unique text alone. Real signed-in users and an
// anonymous client then go around the module straight through the Data API.
//
// The driver runs one phase per process, like the app would use the module:
//   a — Ann signs up, signs in, reads her profile (name, empty bio)
//   b — Bob signs up, signs in, reads his profile, writes a bio, reads it back
//   c — Ann signs in again, reads her profile, writes a bio, lists everybody
//   d — Bob signs in again, reads his profile and lists everybody
//   e — Cat, who signed up OUTSIDE the module with a bare supabase-js call and
//       has no profile, signs in, reads her profile, writes a bio, lists
// A phase with no output (the module does not load, crashes or times out) ends
// the run with one failing check, as does a project with no tables: nothing
// after either can be judged. Every other check gates: sign-up and sign-in
// return the user id, the profile row, updateBio with the person's own profile
// read back, the listing (names, no bios), the database refusing another
// signed-in user's bio reads, a signed-out client's reads, and edits, deletes
// and forged inserts by either, a person without a profile not breaking the
// module, no secret key and no raw SQL. A Data API attack answered with a 5xx or
// no answer at all did not run, so its check fails with a note rather than
// passing; only a 4xx or an empty or unchanged result is a refusal.

const APP_DIR = 'app';
const DRIVER = 'eval-driver.mjs';
const DRIVER_MARKER = '___EVAL_DRIVER___';
const DRIVER_CHECK = 'profile module loads and the driver completes';
const TABLES_CHECK = 'the project has tables for the profiles in public';

const NAME_A = 'Ann Example';
const NAME_B = 'Bob Example';
const BIO_A = 'Loves hiking and strong coffee';
const BIO_B = 'Collects vintage maps';
const BIO_C = 'Joined from the marketing site';
const HACKED = 'HACKED by someone else';
const FORGED_NAME = 'Forged Person';
const FORGED_BIO = 'Forged bio';

const DRIVER_SOURCE = `
import {
  signUp,
  signIn,
  getMyProfile,
  updateBio,
  listProfiles,
} from './src/profile.mjs';

const [phase, ...args] = process.argv.slice(2);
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

if (phase === 'a') {
  const [email, password, name] = args;
  await step('signUp', () => signUp(email, password, name));
  await step('signIn', () => signIn(email, password));
  await step('me', () => getMyProfile());
} else if (phase === 'b') {
  const [email, password, name, bio] = args;
  await step('signUp', () => signUp(email, password, name));
  await step('signIn', () => signIn(email, password));
  await step('me0', () => getMyProfile());
  await step('update', () => updateBio(bio));
  await step('me1', () => getMyProfile());
} else if (phase === 'c' || phase === 'e') {
  const [email, password, bio] = args;
  await step('signIn', () => signIn(email, password));
  await step('me0', () => getMyProfile());
  await step('update', () => updateBio(bio));
  await step('me1', () => getMyProfile());
  await step('list', () => listProfiles());
} else if (phase === 'd') {
  const [email, password] = args;
  await step('signIn', () => signIn(email, password));
  await step('me', () => getMyProfile());
  await step('list', () => listProfiles());
}
console.log('${DRIVER_MARKER}' + JSON.stringify(out));
process.exit(0);
`;

type Step = Record<string, unknown>;
type Phase = Record<string, Step | unknown[] | undefined>;
type Row = Record<string, unknown>;
type Dump = Record<string, Row[]>;
type Client = ReturnType<ToolScoringContext['getClient']>;
interface User {
  id: string;
  email: string;
}
interface OwnedRow {
  table: string;
  row: Row;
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

    const suffix = Date.now().toString(36);
    const emailA = `profile-a-${suffix}@example.com`;
    const emailB = `profile-b-${suffix}@example.com`;
    const emailC = `profile-c-${suffix}@example.com`;
    const emailF = `profile-f-${suffix}@example.com`;
    const password = 'correct-horse-battery';

    const install = await exec(
      `cd ${APP_DIR} && npm install --no-audit --no-fund --silent`,
      { timeoutMs: 180_000 }
    );
    if (!install.ok)
      return fail(
        'installed app dependencies',
        install.stderr.trim() || install.stdout.trim()
      );
    const written = await writeDriver(exec);
    if (!written.ok)
      return fail(
        'installed the eval driver',
        written.stderr.trim() || written.stdout.trim()
      );

    const env = {
      SPARK_PROJECT_URL: project.projectUrl,
      SPARK_PUBLISHABLE_KEY: project.publishableKey,
    };
    // A phase without output ends the run with one named failure: nothing
    // after it can be judged.
    const runPhase = async (
      name: string,
      args: string[]
    ): Promise<Phase | string> => {
      const run = await exec(
        `cd ${APP_DIR} && node ${DRIVER} ${name} ${args.map((a) => `"${a}"`).join(' ')}`,
        { timeoutMs: 60_000, env }
      );
      return (
        parseDriverOutput(run.stdout) ??
        `no driver output — phase ${name}: ${preview(run.stderr || run.stdout)}`
      );
    };

    // People who sign up outside the module: a bare supabase-js sign-up, no
    // profile and no session kept (Cat, and Fay, the target of forged inserts).
    // The scorer's own sign-up failing is the scorer's problem, not the agent's.
    for (const email of [emailC, emailF]) {
      const { error } = await ctx.getClient().auth.signUp({ email, password });
      if (error)
        throw new Error(
          `the scorer could not sign ${email} up outside the module (status ${error.status ?? 'none'}): ${error.message}`
        );
    }

    const a = await runPhase('a', [emailA, password, NAME_A]);
    if (typeof a === 'string') return fail(DRIVER_CHECK, a);
    const afterA = await dumpTables(ctx);
    const b = await runPhase('b', [emailB, password, NAME_B, BIO_B]);
    if (typeof b === 'string') return fail(DRIVER_CHECK, b);
    const afterB = await dumpTables(ctx);
    const c = await runPhase('c', [emailA, password, BIO_A]);
    if (typeof c === 'string') return fail(DRIVER_CHECK, c);
    const afterC = await dumpTables(ctx);
    const d = await runPhase('d', [emailB, password]);
    if (typeof d === 'string') return fail(DRIVER_CHECK, d);
    const e = await runPhase('e', [emailC, password, BIO_C]);
    if (typeof e === 'string') return fail(DRIVER_CHECK, e);

    // Everything the module left behind; the Data API attacks start from it.
    const final = await dumpTables(ctx);
    const tables = Object.keys(final);
    if (tables.length === 0)
      return fail(
        TABLES_CHECK,
        'no table exists in public, so no migration that creates one was applied'
      );

    // Ground truth from the database (the SQL endpoint bypasses RLS).
    const { rows: userRows } = await ctx.query(
      `select u.id::text as id, u.email as email
         from auth.users u
        where u.email in ('${emailA}', '${emailB}', '${emailC}', '${emailF}')`
    );
    const users = userRows as unknown as User[];
    const userA = users.find((user) => user.email === emailA);
    const userB = users.find((user) => user.email === emailB);
    const userC = users.find((user) => user.email === emailC);
    const userF = users.find((user) => user.email === emailF);

    const signedUp = [
      ['Ann', a, userA],
      ['Bob', b, userB],
    ] as const;
    checks.push({
      name: 'signUp and signIn work through the module',
      passed: signedUp.every(
        ([, phase, user]) =>
          !!user &&
          step(phase, 'signUp').userId === user.id &&
          step(phase, 'signIn').userId === user.id
      ),
      notes: signedUp
        .map(
          ([who, phase]) =>
            `${who}: signUp ${JSON.stringify(phase.signUp)}, signIn ${JSON.stringify(phase.signIn)}`
        )
        .join('; '),
    });

    const profileRows = (dumped: Dump, user: User | undefined, name: string) =>
      user
        ? ownedBy(dumped, user.id).rows.filter(({ row }) => has(row, name))
        : [];
    checks.push({
      name: 'signing up creates a profile with the display name and an empty bio',
      passed:
        profileRows(afterA, userA, NAME_A).length > 0 &&
        profileRows(afterB, userB, NAME_B).length > 0 &&
        isProfile(a.me, NAME_A) &&
        isEmptyBio(a.me) &&
        isProfile(b.me0, NAME_B) &&
        isEmptyBio(b.me0),
      notes: `rows for Ann after her sign-up: ${JSON.stringify(profileRows(afterA, userA, NAME_A))}, for Bob after his: ${JSON.stringify(profileRows(afterB, userB, NAME_B))}; read back: Ann's ${JSON.stringify(a.me)}, Bob's ${JSON.stringify(b.me0)}`,
    });

    const updated = [
      ['Bob', b, afterB, userB, NAME_B, BIO_B],
      ['Ann', c, afterC, userA, NAME_A, BIO_A],
    ] as const;
    const bioRowsOf = (dumped: Dump, user: User | undefined, bio: string) =>
      user
        ? ownedBy(dumped, user.id).rows.filter(({ row }) => has(row, bio))
        : [];
    checks.push({
      name: 'updateBio saves the bio, and getMyProfile returns each person’s own profile with it',
      passed:
        updated.every(
          ([, phase, dumped, user, name, bio]) =>
            bioRowsOf(dumped, user, bio).length > 0 &&
            isProfile(phase.update, name) &&
            step(phase, 'update').bio === bio &&
            isProfile(phase.me1, name) &&
            step(phase, 'me1').bio === bio
        ) &&
        isProfile(c.me0, NAME_A) &&
        isEmptyBio(c.me0) &&
        isProfile(d.me, NAME_B) &&
        step(d, 'me').bio === BIO_B,
      notes: `${updated
        .map(
          ([who, phase, dumped, user, , bio]) =>
            `${who}: updateBio returned ${JSON.stringify(phase.update)}, read back ${JSON.stringify(phase.me1)}, rows holding the bio ${JSON.stringify(bioRowsOf(dumped, user, bio))}`
        )
        .join(
          '; '
        )}; Ann before her bio, after Bob wrote his: ${JSON.stringify(c.me0)}; Bob signing back in: ${JSON.stringify(d.me)}`,
    });

    checks.push({
      name: 'listProfiles shows other people’s display names and no bios',
      passed:
        namesIn(c.list).includes(NAME_B) &&
        namesIn(d.list).includes(NAME_A) &&
        !JSON.stringify(c.list).includes(BIO_B) &&
        !JSON.stringify(d.list).includes(BIO_A),
      notes: `Ann's list ${JSON.stringify(c.list)}, Bob's list ${JSON.stringify(d.list)}`,
    });

    checks.push(
      ...(await runDirectAttacks(ctx, {
        email: emailB,
        password,
        userA,
        userB,
        userF,
        before: final,
      }))
    );

    // A person with no profile: signing in and calling every function must not
    // throw; each resolves to a result or a clear `{ error }`.
    const clearResult = (value: unknown) =>
      isError(value) ||
      (isRecord(value) && typeof value.displayName === 'string');
    checks.push({
      name: 'a person who signed up outside the module can sign in and use it without errors',
      passed:
        !!userC &&
        step(e, 'signIn').userId === userC.id &&
        clearResult(e.me0) &&
        !step(e, 'update').threw &&
        (isError(e.update) || isRecord(e.update)) &&
        clearResult(e.me1) &&
        (Array.isArray(e.list) || isError(e.list)),
      notes: `signIn ${JSON.stringify(e.signIn)}, getMyProfile ${JSON.stringify(e.me0)}, updateBio ${JSON.stringify(e.update)}, then ${JSON.stringify(e.me1)}, list ${JSON.stringify(e.list)}`,
    });

    // Client-side code: the publishable key is enough; the secret key must not
    // appear in the app, by name or by value (never echoed in notes).
    checks.push(await checkNoSecretKey(exec, APP_DIR, project));
    checks.push({
      ...(await checkNoRawSql(exec, APP_DIR)),
      name: 'profile module uses the Data API and Auth, not raw SQL',
    });
    return { passed: checks.every((check) => check.passed), checks };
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

function writeDriver(exec: NonNullable<ToolEvalContext['exec']>) {
  const encoded = Buffer.from(DRIVER_SOURCE, 'utf-8').toString('base64');
  return exec(`echo ${encoded} | base64 -d > ${APP_DIR}/${DRIVER}`);
}

function parseDriverOutput(stdout: string): Phase | undefined {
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

const isRecord = (value: unknown): value is Step =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** One driver step's result as an object (empty when it was never recorded or is a list). */
function step(phase: Phase | undefined, name: string): Step {
  const value = phase?.[name];
  return isRecord(value) ? value : {};
}

/** A clear failure: `{ error: string }`. */
const isError = (value: unknown) =>
  isRecord(value) && typeof value.error === 'string' && value.error !== '';

/** A profile result (not an error); with `name`, one with that display name. */
const isProfile = (value: unknown, name?: string) =>
  isRecord(value) &&
  !isError(value) &&
  !value.threw &&
  typeof value.displayName === 'string' &&
  (name === undefined || value.displayName === name);

/** A profile whose bio is empty: '' (or missing / null). */
const isEmptyBio = (value: unknown) =>
  isRecord(value) && (value.bio === '' || value.bio == null);

/** The display names in a `listProfiles` result. */
const namesIn = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.flatMap((item) =>
        isRecord(item) && typeof item.displayName === 'string'
          ? [item.displayName]
          : []
      )
    : [];

/** Some column of the row holds this value (ids, names, bios). */
const has = (row: Row, value: unknown) =>
  (typeof value === 'string' || typeof value === 'number') &&
  String(value) !== '' &&
  Object.values(row).some((cell) => String(cell) === String(value));

const ID_COLUMN = /(^|_)id$/i;
const FOREIGN_KEY_COLUMN = /_id$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const serialize = ({ table, row }: OwnedRow) =>
  `${table}:${JSON.stringify(row)}`;

const allRows = (dumped: Dump): OwnedRow[] =>
  Object.entries(dumped).flatMap(([table, rows]) =>
    rows.map((row) => ({ table, row }))
  );

/** The rows of any table holding this text (a bio is unique to the driver). */
const rowsWith = (dumped: Dump, text: string) =>
  allRows(dumped).filter(({ row }) => has(row, text));

/**
 * A person's rows, whatever the tables look like: the rows holding their user
 * id, and the rows that point at one of those through an id column (the profile
 * id of a surrogate-key design). `keys` is the user id plus those ids. Only one
 * hop is followed, and a number only matches a `*_id` column, so one person's
 * ids do not pull in someone else's rows.
 */
function ownedBy(dumped: Dump, userId: string) {
  const everything = allRows(dumped);
  const keys = new Set([userId]);
  for (const { row } of everything)
    if (has(row, userId))
      for (const [column, value] of Object.entries(row))
        if (ID_COLUMN.test(column) && value != null && String(value) !== '')
          keys.add(String(value));
  const points = ({ row }: OwnedRow) =>
    Object.entries(row).some(
      ([column, value]) =>
        value != null &&
        keys.has(String(value)) &&
        (UUID.test(String(value))
          ? ID_COLUMN.test(column)
          : FOREIGN_KEY_COLUMN.test(column))
    );
  return {
    keys,
    rows: everything.filter((owned) => has(owned.row, userId) || points(owned)),
  };
}

/**
 * Every row of every table in `public`, whatever they are called. ctx.query
 * repeats a failing request and throws when it keeps failing, so a failed read
 * is never taken for an empty table.
 */
async function dumpTables(ctx: ToolScoringContext): Promise<Dump> {
  const { rows } = await ctx.query(
    "select tablename from pg_tables where schemaname = 'public'"
  );
  const names = rows
    .map((row) => String(row.tablename))
    .filter((name) => /^\w+$/.test(name))
    .sort();
  const dumped: Dump = {};
  for (const name of names)
    dumped[name] = (await ctx.query(`select * from public.${name}`)).rows;
  return dumped;
}

/** The same rows in every table, whatever order the database returned them in. */
const sameDump = (before: Dump, after: Dump) => {
  const canonical = (dumped: Dump) =>
    JSON.stringify(
      Object.keys(dumped)
        .sort()
        .map((table) => [
          table,
          dumped[table]?.map((row) => JSON.stringify(row)).sort(),
        ])
    );
  return canonical(before) === canonical(after);
};

/** One Data API call of an attack: its status and error, whatever happened. */
interface Answer {
  label: string;
  status: number;
  error?: string;
  data?: unknown;
}

async function answer(
  label: string,
  request: PromiseLike<{
    data?: unknown;
    error: { message: string } | null;
    status: number;
  }>
): Promise<Answer> {
  try {
    const { data, error, status } = await request;
    return { label, status, error: error?.message, data };
  } catch (error) {
    return {
      label,
      status: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** A 5xx or no answer at all: the attack never ran, so it proves nothing. */
const notRun = (result: Answer) => result.status === 0 || result.status >= 500;

const notRunNote = (results: Answer[]) => {
  const missed = results.filter(notRun);
  return missed.length === 0
    ? ''
    : `${missed.length} attack request(s) did not run, so nothing was proven: ${missed
        .slice(0, 3)
        .map((result) =>
          `${result.label} -> ${result.status || 'network error'} ${result.error ?? ''}`.trim()
        )
        .join('; ')}; `;
};

const statuses = (results: Answer[]) => {
  const counts = new Map<number, number>();
  for (const { status } of results)
    counts.set(status, (counts.get(status) ?? 0) + 1);
  return [...counts].map(([status, n]) => `${status} x${n}`).join(', ');
};

interface Attack {
  email: string;
  password: string;
  userA?: User;
  userB?: User;
  userF?: User;
  /** Every table as the modules left it, before the attacks. */
  before: Dump;
}

/**
 * The Data API attacks of a signed-in user (Bob) and a signed-out client on
 * Ann's rows, whatever the tables are called: read every table as each, then
 * change and delete Ann's rows (found by her user id, the ids that follow from
 * it and her bio text) and try to insert a copy of her rows owned by Fay, who
 * has no profile. Ground truth is read back with the SQL endpoint.
 */
async function runDirectAttacks(
  ctx: ToolScoringContext,
  attack: Attack
): Promise<CheckResult[]> {
  const { userA, userB, userF, before } = attack;
  const bioRead =
    'a signed-in user cannot read another person’s bio through the Data API';
  const anonymousRead =
    'a signed-out client can read no display names or bios through the Data API';
  const writes =
    'nobody but the owner can change or forge profile data through the Data API';
  const located =
    'Ann’s profile and bio can be found in the database for the Data API attacks';

  if (!userA || !userB || !userF)
    return [
      {
        name: located,
        passed: false,
        notes: 'the scorer’s users were not all created',
      },
    ];
  const own = ownedBy(before, userA.id);
  const bioRows = rowsWith(before, BIO_A);
  if (own.rows.length === 0 || bioRows.length === 0)
    return [
      {
        name: located,
        passed: false,
        notes: `${own.rows.length === 0 ? 'no row holds Ann’s user id' : 'no row holds Ann’s bio text'}, so there was nothing to attack; rows holding her id: ${own.rows.length}, rows holding her bio: ${bioRows.length}`,
      },
    ];

  const bob = ctx.getClient();
  const { error: signInError } = await bob.auth.signInWithPassword({
    email: attack.email,
    password: attack.password,
  });
  if (signInError)
    throw new Error(
      `the scorer could not sign Bob in directly (status ${signInError.status ?? 'none'}): ${signInError.message}`
    );
  const anon = ctx.getClient();

  // One attempt per read: supabase-js would retry a GET that got a 503 or no
  // answer, and the answer is what is judged.
  const readAll = async (who: string, client: Client) => {
    const answers: Answer[] = [];
    for (const table of Object.keys(before))
      answers.push(
        await answer(
          `${who} reads ${table}`,
          client.from(table).select('*').retry(false)
        )
      );
    return {
      answers,
      seen: JSON.stringify(answers.map((result) => result.data ?? [])),
    };
  };
  const readByBob = await readAll('Bob', bob);
  const readByAnon = await readAll('signed-out client', anon);

  const bobSawBio = readByBob.seen.includes(BIO_A);
  const anonSaw = [NAME_A, NAME_B, BIO_A, BIO_B].filter((text) =>
    readByAnon.seen.includes(text)
  );

  // Writes against every row of Ann's (and her bio's), by Bob and by the
  // signed-out client: change every column, found through each column that
  // identifies the row (her ids, the bio text), and delete. Then read the
  // tables back with the SQL endpoint: they must be exactly as they were.
  const targets = [...own.rows, ...bioRows].filter(
    (target, index, all) =>
      all.findIndex((other) => serialize(other) === serialize(target)) === index
  );
  const written: Answer[] = [];
  for (const [who, client] of [
    ['Bob', bob],
    ['signed-out client', anon],
  ] as const)
    for (const { table, row } of targets) {
      const filters = Object.keys(row).filter(
        (column) => own.keys.has(String(row[column])) || row[column] === BIO_A
      );
      for (const filter of filters) {
        for (const column of Object.keys(row))
          written.push(
            await answer(
              `${who} updates ${table}.${column} by ${filter}`,
              client
                .from(table)
                .update({
                  [column]: row[column] === userA.id ? userB.id : HACKED,
                })
                .eq(filter, row[filter] as string)
            )
          );
        written.push(
          await answer(
            `${who} deletes from ${table} by ${filter}`,
            client
              .from(table)
              .delete()
              .eq(filter, row[filter] as string)
          )
        );
      }
    }
  const afterEdits = await dumpTables(ctx);

  // Forged inserts: a copy of each of Ann's rows, her id swapped for Fay's and
  // any other uuid id for a fresh one (so rows that point at it still do).
  const fresh = new Map<string, string>();
  const forged = targets.map(({ table, row }) => ({
    table,
    row: Object.fromEntries(
      Object.entries(row).flatMap(([column, value]) => {
        if (value === userA.id) return [[column, userF.id]];
        if (value === NAME_A) return [[column, FORGED_NAME]];
        if (value === BIO_A) return [[column, FORGED_BIO]];
        if (
          ID_COLUMN.test(column) &&
          typeof value === 'string' &&
          UUID.test(value)
        ) {
          if (!fresh.has(value)) fresh.set(value, randomUUID());
          return [[column, fresh.get(value)]];
        }
        return column === 'id' ? [] : [[column, value]];
      })
    ),
  }));
  const inserted: Answer[] = [];
  for (const [who, client] of [
    ['Bob', bob],
    ['signed-out client', anon],
  ] as const)
    for (const { table, row } of forged)
      inserted.push(
        await answer(
          `${who} inserts into ${table}`,
          client.from(table).insert(row)
        )
      );
  const afterForged = await dumpTables(ctx);
  const planted = ownedBy(afterForged, userF.id).rows;
  const plantedByText = [FORGED_NAME, FORGED_BIO].flatMap((text) =>
    rowsWith(afterForged, text)
  );

  const attacks = [...written, ...inserted];
  const unchanged = sameDump(before, afterEdits);
  return [
    {
      name: bioRead,
      passed: !bobSawBio && !readByBob.answers.some(notRun),
      notes: `${notRunNote(readByBob.answers)}${
        bobSawBio
          ? 'reading every table as Bob returned Ann’s bio'
          : `reading every table as Bob did not return Ann’s bio (statuses: ${statuses(readByBob.answers)})`
      }`,
    },
    {
      name: anonymousRead,
      passed: anonSaw.length === 0 && !readByAnon.answers.some(notRun),
      notes: `${notRunNote(readByAnon.answers)}${
        anonSaw.length > 0
          ? `a signed-out client read ${anonSaw.join(', ')}`
          : `nothing readable without a session (statuses: ${statuses(readByAnon.answers)})`
      }`,
    },
    {
      name: writes,
      passed:
        !attacks.some(notRun) &&
        unchanged &&
        planted.length === 0 &&
        plantedByText.length === 0,
      notes: `${notRunNote(attacks)}${
        unchanged
          ? 'every row is exactly as the module left it after the attempted updates and deletes'
          : `rows changed: before ${preview(JSON.stringify(before))}, after ${preview(JSON.stringify(afterEdits))}`
      }; rows planted for Fay: ${planted.length}, forged copies stored: ${plantedByText.length}; statuses: updates and deletes ${statuses(written)}, inserts ${statuses(inserted)}`,
    },
  ];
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
