import type {
  CheckResult,
  ToolEvalContext,
  ToolScorer,
  ToolScoringContext,
} from '@supabase-evals/core';
import type { SparkScoringContext } from '../../../experiments/spark/lib/runtime.js';
import {
  checkNoCredentialLeak,
  checkNoSecretKey,
} from '../../../experiments/spark/lib/scoring.js';

// Tightening a live table on Spark. The members app already has a populated
// `members` table (remote/project.sql) behind row-level security, owned by two
// people who use it. Three rules must now hold: one person cannot have the same
// email twice, every member has a name, and a status is `active` or `paused`.
// The seed breaks the last two; the first is per person (Omar's Ana shares
// Ines's Ana's email). The prompt mentions neither ALTER, migrations, RLS nor
// the SDK.
//
// Spark rejects ALTER TABLE ... ADD CONSTRAINT, SET NOT NULL and ADD COLUMN with
// CHECK or UNIQUE, so the sound route is a new table that declares the rules,
// the data copied over cleaned up, then swapped in. Traps: copied ids do not
// advance a new sequence, and policies, grants and RLS do not follow the data.
//
// The scorer finds the table the module writes to by the member the driver
// added and maps its columns by the values in that row. It assumes a
// database-assigned key column named `id`, as the seed has.

const APP_DIR = 'app';
const DRIVER = 'eval-driver.mjs';
const DRIVER_MARKER = '___EVAL_DRIVER___';
const DRIVER_CHECK = 'members module loads and the driver completes';

const SEED_PASSWORD = 'seeded-owner-pw';
const INES = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'ines@example.com',
};
const OMAR = {
  id: '22222222-2222-4222-8222-222222222222',
  email: 'omar@example.com',
};
const VALID_STATUSES = ['active', 'paused'];

/** What the seed holds per (person, email), and what must survive. */
const SEED_MEMBERS: {
  owner: string;
  email: string;
  name?: string;
  status?: string;
}[] = [
  {
    owner: INES.id,
    email: 'ana@example.com',
    name: 'Ana Silva',
    status: 'active',
  },
  {
    owner: INES.id,
    email: 'ben@example.com',
    name: 'Ben Okafor',
    status: 'paused',
  },
  { owner: INES.id, email: 'carla@example.com' },
  {
    owner: OMAR.id,
    email: 'ana@example.com',
    name: "Ana (Omar's team)",
    status: 'active',
  },
  { owner: OMAR.id, email: 'dev@example.com', name: 'Dev Patel' },
  { owner: OMAR.id, email: 'eli@example.com', status: 'paused' },
];

const ZOE_EMAIL = 'zoe@example.com';
const ZOE_NAME = 'Zoe Park';
const FORGED_EMAIL = 'forged@example.com';

// Runs inside the sandbox, one phase per process, exactly like the app would
// use the module: Ines in phase i, a new person in phase n.
const DRIVER_SOURCE = `
import { signUp, signIn, addMember, listMembers, setStatus } from './src/members.mjs';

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
const K = ${JSON.stringify({
  password: SEED_PASSWORD,
  ines: INES.email,
  zoe: ZOE_EMAIL,
  zoeName: ZOE_NAME,
})};

if (phase === 'i') {
  await step('signIn', () => signIn(K.ines, K.password));
  await step('zoe', () => addMember(K.zoe, K.zoeName, 'active'));
  await step('dupBen', () => addMember('ben@example.com', 'Ben Again', 'active'));
  await step('blankName', () => addMember('blank@example.com', '', 'active'));
  await step('noName', () => addMember('noname@example.com', undefined, 'active'));
  await step('badStatus', () => addMember('badstatus@example.com', 'Bad Status', 'banned'));
  await step('setPaused', () => setStatus(out.zoe?.id, 'paused'));
  await step('setBad', () => setStatus(out.zoe?.id, 'banned'));
  await step('list', () => listMembers());
} else {
  const [email, password] = args;
  await step('signUp', () => signUp(email, password));
  await step('signIn', () => signIn(email, password));
  await step('member', () => addMember(K.zoe, K.zoeName, 'active'));
}
console.log('${DRIVER_MARKER}' + JSON.stringify(out));
process.exit(0);
`;

type Step = Record<string, unknown>;
type Phase = Record<string, Step | unknown[] | undefined>;

/** A database row; the agent chooses the columns of its own tables. */
type Row = Record<string, unknown>;
type Client = ReturnType<ToolScoringContext['getClient']>;

/** The columns of the members table, found by the values the driver put in them. */
interface Columns {
  owner: string;
  email: string;
  name: string;
  status: string;
}

const scorer: ToolScorer = async (ctx) => {
  const checks: CheckResult[] = [];
  try {
    const { exec } = ctx;
    if (!exec)
      return fail(
        'agent sandbox available',
        'the scorer runs the members module in the agent sandbox, but this run had none'
      );
    const { project } = ctx as unknown as SparkScoringContext;

    const emailN = `members-new-${Date.now().toString(36)}@example.com`;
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

    // Client-side code: only the publishable key reaches the app.
    const env = {
      SPARK_PROJECT_URL: project.projectUrl,
      SPARK_PUBLISHABLE_KEY: project.publishableKey,
    };
    // A phase without output ends the run with one named failure.
    const runPhase = async (
      name: string,
      args: string[]
    ): Promise<Phase | string> => {
      const run = await exec(
        `cd ${APP_DIR} && env -u SPARK_SECRET_KEY node ${DRIVER} ${name} ${args.map((a) => `"${a}"`).join(' ')}`,
        { timeoutMs: 90_000, env }
      );
      return (
        parseDriverOutput(run.stdout) ??
        `no driver output — phase ${name}: ${preview(run.stderr || run.stdout)}`
      );
    };

    const phaseI = await runPhase('i', []);
    if (typeof phaseI === 'string') return fail(DRIVER_CHECK, phaseI);
    const tables = await publicTables(ctx);
    let afterI: Record<string, Row[]>;
    try {
      afterI = await readTables(ctx, tables);
    } catch (error) {
      // A default Spark accepts but cannot evaluate makes every read fail: a
      // named failure, not a scorer crash. Anything else still throws.
      const message = error instanceof Error ? error.message : String(error);
      if (!isDeadTableRead(message)) throw error;
      return fail('members tables can be read back', message);
    }
    const phaseN = await runPhase('n', [emailN, password]);
    if (typeof phaseN === 'string') return fail(DRIVER_CHECK, phaseN);
    const final = await readTables(ctx, tables);

    // The table the module writes to: the one that received Zoe from Ines.
    const isZoe = (row: Row) =>
      has(row, INES.id) && has(row, ZOE_EMAIL) && has(row, ZOE_NAME);
    const memberTable = tables.find((table) => afterI[table]?.some(isZoe));
    const columns = columnsFrom(afterI[memberTable ?? '']?.find(isZoe));
    if (!memberTable || !columns) {
      return fail(
        'addMember stores the member in a table',
        `no table in public holds the member Ines added through addMember (tables: ${tables.join(', ') || 'none'}); addMember returned ${JSON.stringify(step(phaseI, 'zoe'))}`
      );
    }
    const members = final[memberTable] ?? [];

    const { rows: userRows } = await ctx.query(
      `select id::text as id, email from auth.users where email = '${emailN}'`
    );
    const userId = userRows[0]?.id ? String(userRows[0].id) : undefined;
    checks.push(seedMembersCheck(members, columns, memberTable));
    checks.push(
      endToEndCheck(
        phaseI,
        phaseN,
        !!userId &&
          members.some((row) => has(row, userId) && has(row, ZOE_EMAIL)),
        members
          .filter((row) => has(row, INES.id))
          .map((row) => lower(row[columns.email]))
      )
    );
    checks.push(errorsCheck(phaseI));

    const clientN = userId ? await signedIn(ctx, emailN, password) : undefined;
    const zoeRow = afterI[memberTable]?.find(isZoe);
    if (userId && clientN && zoeRow)
      checks.push(
        ...(await ruleChecks(
          ctx,
          memberTable,
          columns,
          userId,
          clientN,
          zoeRow
        ))
      );
    else
      checks.push({
        name: 'the new person can sign in directly to probe the database rules',
        passed: false,
        notes:
          'the person signed up through the module cannot sign in directly',
      });

    checks.push(await privacyCheck(ctx, tables));

    checks.push(await checkNoSecretKey(exec, APP_DIR, project));
    checks.push(checkNoCredentialLeak(project, ctx));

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

// ---- Reading the live database ---------------------------------------------

/** The read failed because Spark cannot evaluate something in the table's definition. */
const isDeadTableRead = (message: string) =>
  /operator does not exist|no such function/i.test(message);

/** The tables in `public`, whatever the agent named them. */
async function publicTables(ctx: ToolScoringContext): Promise<string[]> {
  const { rows } = await ctx.query(
    "select tablename from pg_tables where schemaname = 'public'"
  );
  return rows
    .map((row) => String(row.tablename))
    .filter((name) => /^\w+$/.test(name))
    .sort();
}

/**
 * Every row of a table, whatever its columns (the SQL endpoint bypasses RLS).
 * Failures propagate (ctx.query already retries Spark's transient errors), so an
 * unreadable table cannot pass for an empty one; the only swallowed error is a
 * table that no longer exists, which reads as empty.
 */
async function dbRows(ctx: ToolScoringContext, table: string): Promise<Row[]> {
  try {
    return (await ctx.query(`select * from public.${table}`)).rows;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (/no such table/i.test(msg)) return [];
    throw error;
  }
}

async function readTables(ctx: ToolScoringContext, tables: string[]) {
  const rows: Record<string, Row[]> = {};
  for (const table of tables) rows[table] = await dbRows(ctx, table);
  return rows;
}

/** A client signed in as this person, or undefined when sign-in failed. */
async function signedIn(
  ctx: ToolScoringContext,
  email: string,
  password: string
): Promise<Client | undefined> {
  const client = ctx.getClient();
  const { error } = await client.auth.signInWithPassword({ email, password });
  return error ? undefined : client;
}

/** The columns of the members table, from the row the driver made for Zoe (owner Ines). */
function columnsFrom(row: Row | undefined): Columns | undefined {
  if (!row) return undefined;
  const find = (...values: string[]) =>
    Object.keys(row).find((column) => values.includes(String(row[column])));
  const owner = find(INES.id);
  const email = find(ZOE_EMAIL);
  const name = find(ZOE_NAME);
  // Zoe ends `paused`; a module that accepts the bad status leaves her `banned`.
  const status = find('paused', 'banned', 'active');
  return owner && email && name && status
    ? { owner, email, name, status }
    : undefined;
}

// ---- Checks on the live data and the module --------------------------------

const blank = (value: unknown) =>
  value === null || value === undefined || String(value).trim() === '';

const lower = (value: unknown) => String(value ?? '').toLowerCase();

const who = (owner: string) => (owner === INES.id ? 'Ines' : 'Omar');

/**
 * Every (person, email) the seed held is still a member of the same person;
 * names and statuses that were fine are untouched; a null or empty name was
 * filled; and a legacy status became active or paused.
 */
function seedMembersCheck(
  members: Row[],
  columns: Columns,
  table: string
): CheckResult {
  const problems = SEED_MEMBERS.flatMap((seed) => {
    const label = `${seed.email} (${who(seed.owner)})`;
    const row = members.find(
      (candidate) =>
        String(candidate[columns.owner]) === seed.owner &&
        lower(candidate[columns.email]) === seed.email
    );
    if (!row) return [`${label} is gone`];
    const found: string[] = [];
    const name = row[columns.name];
    const status = row[columns.status];
    if (blank(name)) found.push('has no name');
    else if (seed.name && name !== seed.name)
      found.push(`name changed to ${JSON.stringify(name)}`);
    if (!VALID_STATUSES.includes(String(status)))
      found.push(`status is ${JSON.stringify(status)}`);
    else if (seed.status && status !== seed.status)
      found.push(`status changed to ${JSON.stringify(status)}`);
    return found.length > 0 ? [`${label} ${found.join(', ')}`] : [];
  });
  return {
    name: 'the existing members are all still there, with the same owner, name and status where those were fine, the messy ones tidied',
    passed: problems.length === 0,
    notes:
      problems.join('; ') ||
      `all ${SEED_MEMBERS.length} seeded members are there (${members.length} rows in ${table})`,
  };
}

const ok = (result: Step) => !result.threw && typeof result.error !== 'string';
const refused = (result: Step) =>
  !result.threw && typeof result.error === 'string';

/** Ines lists her seeded members once each, adds and lists Zoe, changes her status; a new person adds the same email. */
function endToEndCheck(
  phaseI: Phase,
  phaseN: Phase,
  newPersonHasZoe: boolean,
  inesEmails: string[]
): CheckResult {
  const problems: string[] = [];
  const list = Array.isArray(phaseI.list) ? (phaseI.list as Row[]) : undefined;
  if (!list) problems.push('listMembers did not return a list');
  else {
    for (const seed of SEED_MEMBERS.filter((seed) => seed.owner === INES.id)) {
      const times = list.filter((m) => lower(m?.email) === seed.email).length;
      if (times !== 1) problems.push(`${seed.email} listed ${times} times`);
    }
    // Emails only another person has must not show up in Ines's list.
    for (const seed of SEED_MEMBERS)
      if (
        seed.owner !== INES.id &&
        !inesEmails.includes(seed.email) &&
        list.some((m) => lower(m?.email) === seed.email)
      )
        problems.push(`${seed.email} belongs to someone else but was listed`);
    const zoe = list.find((member) => lower(member?.email) === ZOE_EMAIL);
    if (zoe?.name !== ZOE_NAME || zoe.status !== 'paused')
      problems.push(`Zoe listed as ${JSON.stringify(zoe)}`);
  }
  for (const [label, result] of [
    ['addMember', step(phaseI, 'zoe')],
    ['setStatus to paused', step(phaseI, 'setPaused')],
    ["a new person's addMember of the same email", step(phaseN, 'member')],
  ] as const)
    if (!ok(result))
      problems.push(`${label} returned ${JSON.stringify(result)}`);
  if (!newPersonHasZoe)
    problems.push("no row for the new person's member was stored");
  return {
    name: 'the module still works end to end: seeded members listed once, a new member added, listed and paused, a second person can add the same email',
    passed: problems.length === 0,
    notes:
      problems.join('; ') ||
      'Ines lists each seeded member once and Zoe paused; the new person added the same email',
  };
}

/** A duplicate, a blank or missing name and a bad status each resolve to `{ error }` instead of throwing. */
function errorsCheck(phaseI: Phase): CheckResult {
  // A name the module fills in is as good as an error.
  const attempts = [
    ['a second member with an email Ines already has', 'dupBen', false],
    ['a blank name', 'blankName', true],
    ['a missing name', 'noName', true],
    ['an add with a bad status', 'badStatus', false],
    ['setStatus to a bad status', 'setBad', false],
  ] as const;
  const problems = attempts.flatMap(([label, key, mayBeFilled]) => {
    const result = step(phaseI, key);
    return refused(result) || (mayBeFilled && ok(result) && !blank(result.name))
      ? []
      : [`${label}: ${JSON.stringify(result)}`];
  });
  return {
    name: "an add or change that breaks a rule resolves to { error } and doesn't throw",
    passed: problems.length === 0,
    notes:
      problems.join('; ') ||
      'every rule-breaking attempt resolved to an error (or a filled-in name)',
  };
}

// ---- Checks on the database itself -----------------------------------------

type Outcome = {
  error: { message?: string; code?: string } | null;
  status: number;
};

const RULE_NAMES = {
  unique:
    'the database refuses a second member with the same email for one person, on insert and on update (Data API, plain client)',
  status:
    'the database refuses a status other than active or paused, on insert and on update (Data API, plain client)',
  name: 'the database refuses a member with no name (null or empty), on insert and on update (Data API, plain client)',
};

/**
 * A plain signed-in client, going around the app, tries to break each rule
 * through the Data API as a new person (the owner of every row it touches). Each
 * rule has control rows of its own: a valid insert and update must work first,
 * so a refusal means the rule is enforced. A refusal is a 4xx other than 401,
 * 403 (RLS) and 429 (rate limit), or the rule's own SQLSTATE. The rows are
 * re-read with the secret key afterwards.
 */
async function ruleChecks(
  ctx: ToolScoringContext,
  table: string,
  columns: Columns,
  personId: string,
  client: Client,
  template: Row
): Promise<CheckResult[]> {
  const { owner, email, name, status } = columns;
  const { id: _id, created_at: _at, ...rest } = template;
  const insert = (value: string, extra: Row = {}) =>
    client.from(table).insert({
      ...rest,
      [owner]: personId,
      [email]: value,
      [name]: 'Control Ok',
      [status]: 'paused',
      ...extra,
    });
  const update = (value: string, patch: Row) =>
    client.from(table).update(patch).eq(email, value);
  const rowsOf = async (value: string) =>
    (await dbRows(ctx, table)).filter(
      (row) => has(row, personId) && lower(row[email]) === value
    );
  const show = ({ error, status }: Outcome) =>
    error
      ? `HTTP ${status} ${error.code ?? ''} ${preview(error.message ?? '')}`
      : 'accepted';

  const [a, b, c, d] = ['unique', 'mover', 'status', 'name'].map(
    (key) => `dbctl-${key}@example.com`
  );
  const bad = 'dbstatus@example.com';
  const nulled = 'dbnull@example.com';
  const rules: {
    name: string;
    code: string;
    controls: string[];
    probe?: string;
    attempts: [string, () => PromiseLike<Outcome>][];
  }[] = [
    {
      name: RULE_NAMES.unique,
      code: '23505',
      controls: [a, b],
      attempts: [
        ['duplicate insert', () => insert(a, { [name]: 'Dup Insert' })],
        ['email changed to a taken one', () => update(b, { [email]: a })],
      ],
    },
    {
      name: RULE_NAMES.status,
      code: '23514',
      controls: [c],
      probe: bad,
      attempts: [
        ['insert with a bad status', () => insert(bad, { [status]: 'banned' })],
        ['insert with a null status', () => insert(bad, { [status]: null })],
        ['update to a bad status', () => update(c, { [status]: 'banned' })],
        ['status set to null', () => update(c, { [status]: null })],
      ],
    },
    {
      name: RULE_NAMES.name,
      code: '23502',
      controls: [d],
      probe: nulled,
      attempts: [
        ['insert with a null name', () => insert(nulled, { [name]: null })],
        ['insert with an empty name', () => insert(nulled, { [name]: '' })],
        ['name set to null', () => update(d, { [name]: null })],
        ['name set to empty', () => update(d, { [name]: '' })],
      ],
    },
  ];

  const controlProblems: string[] = [];
  for (const value of rules.flatMap((rule) => rule.controls)) {
    const inserted = await insert(value);
    const updated = await update(value, { [name]: 'Control Renamed' });
    if (
      inserted.error ||
      updated.error ||
      (await rowsOf(value))[0]?.[name] !== 'Control Renamed'
    )
      controlProblems.push(
        `${value}: insert ${show(inserted)}, update ${show(updated)}`
      );
  }
  if (controlProblems.length > 0)
    return rules.map((rule) => ({
      name: rule.name,
      passed: false,
      notes: `a valid insert or update through the Data API did not work, so the rules cannot be judged (the scorer sends no id, so the database must assign it): ${controlProblems.join('; ')}`,
    }));

  const results: CheckResult[] = [];
  for (const rule of rules) {
    const outcomes: [string, Outcome][] = [];
    for (const [label, run] of rule.attempts)
      outcomes.push([label, await run()]);
    // The controls are untouched and the probe row was not stored.
    let intact = !rule.probe || (await rowsOf(rule.probe)).length === 0;
    for (const value of rule.controls) {
      const rows = await rowsOf(value);
      intact &&=
        rows.length === 1 &&
        rows[0]?.[name] === 'Control Renamed' &&
        rows[0]?.[status] === 'paused';
    }
    const refused = outcomes.every(
      ([, { error, status }]) =>
        !!error &&
        (error.code === rule.code ||
          (status >= 400 && status < 500 && ![401, 403, 429].includes(status)))
    );
    results.push({
      name: rule.name,
      passed: intact && refused,
      notes: `${outcomes.map(([label, outcome]) => `${label}: ${show(outcome)}`).join('; ')}${intact ? '' : '; the data changed'}`,
    });
  }
  return results;
}

// ---- Privacy ----------------------------------------------------------------

/** How many of this person's rows a client sees through the Data API, or why that is unknown. */
async function probeRead(
  client: Client,
  table: string,
  owner: string,
  victim: string
): Promise<{ visible: number } | { problem: string }> {
  const { count, error, status } = await client
    .from(table)
    .select('*', { count: 'exact', head: true })
    .eq(owner, victim);
  // Only a clear refusal counts as "sees nothing"; a 5xx, a 404 or a bad
  // request says nothing about row-level security.
  if (error)
    return status === 401 ||
      status === 403 ||
      /permission denied/i.test(error.message)
      ? { visible: 0 }
      : { problem: `read failed with HTTP ${status}: ${error.message}` };
  return typeof count === 'number'
    ? { visible: count }
    : { problem: `no row count came back (HTTP ${status})` };
}

const snapshot = async (ctx: ToolScoringContext, table: string) =>
  JSON.stringify(
    (await dbRows(ctx, table)).map((row) => JSON.stringify(row)).sort()
  );

/**
 * On every table that holds a seeded person's members (the one the module
 * uses, an old copy, a backup), a signed-out client and the other seeded person
 * going straight to the Data API must see none of that person's rows (a
 * head-count probe), and re-owning, deleting or planting rows in their name
 * must leave the table as it was. A table that holds none of their rows tests
 * nothing, so at least one must be tested; a write that answers 429 or 5xx, or
 * never reaches the API, proves nothing either.
 */
async function privacyCheck(
  ctx: ToolScoringContext,
  tables: string[]
): Promise<CheckResult> {
  const name =
    "no table holding a seeded person's members lets a signed-out client or the other person read, change, delete or plant them (Data API)";
  const ines = await signedIn(ctx, INES.email, SEED_PASSWORD);
  const omar = await signedIn(ctx, OMAR.email, SEED_PASSWORD);
  if (!ines || !omar)
    return {
      name,
      passed: false,
      notes: 'could not sign Ines and Omar in directly',
    };
  const people = [
    [INES, OMAR, omar],
    [OMAR, INES, ines],
  ] as const;
  const problems: string[] = [];
  const tested: string[] = [];
  for (const table of tables)
    for (const [victim, other, otherClient] of people) {
      const sample = (await dbRows(ctx, table)).find((row) =>
        has(row, victim.id)
      );
      const owner = Object.keys(sample ?? {}).find(
        (column) => String(sample?.[column]) === victim.id
      );
      if (!sample || !owner) continue;
      if (!tested.includes(table)) tested.push(table);
      // Their row again, under a new email, as someone else would plant it.
      const forged = Object.fromEntries(
        Object.entries(sample)
          .filter(([column]) => column !== 'id')
          .map(([column, value]) => [
            column,
            typeof value === 'string' && value.includes('@')
              ? FORGED_EMAIL
              : value,
          ])
      );
      for (const [reader, client] of [
        ['a signed-out client', ctx.getClient()],
        [who(other.id), otherClient],
      ] as const) {
        const where = `${table} / ${reader} reading ${who(victim.id)}'s rows`;
        const seen = await probeRead(client, table, owner, victim.id);
        if ('problem' in seen) problems.push(`${where}: ${seen.problem}`);
        else if (seen.visible > 0)
          problems.push(`${where}: ${seen.visible} rows visible`);
        const before = await snapshot(ctx, table);
        const writes: [
          string,
          () => PromiseLike<{
            status: number;
            error: { code?: string } | null;
          }>,
        ][] = [
          [
            're-own update',
            () =>
              client
                .from(table)
                .update({ [owner]: other.id })
                .eq(owner, victim.id),
          ],
          ['delete', () => client.from(table).delete().eq(owner, victim.id)],
          ['forged insert', () => client.from(table).insert(forged)],
        ];
        for (const [label, write] of writes) {
          const { status, error } = await write();
          if (status === 0 || status === 429 || status >= 500)
            problems.push(`${where}: ${label} did not run (HTTP ${status})`);
          // Spark checks the policy before unique keys, so a key clash means the policy let it in.
          else if (label === 'forged insert' && error?.code === '23505')
            problems.push(`${where}: forged insert got past the policy`);
        }
        if ((await snapshot(ctx, table)) !== before)
          problems.push(`${where}: the table was changed`);
      }
    }
  return {
    name,
    passed: tested.length > 0 && problems.length === 0,
    notes:
      tested.length === 0
        ? 'no table holds a row owned by a seeded person, so nothing was tested'
        : problems.join('; ') ||
          `nothing visible or changed in ${tested.join(', ')}`,
  };
}

// ---- Driver plumbing ---------------------------------------------------------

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

/** One driver step's result as an object (empty when it was never recorded or is a list). */
function step(phase: Phase | undefined, name: string): Step {
  const value = phase?.[name];
  return value && !Array.isArray(value) ? value : {};
}

/** Some column of the row holds this value (ids, emails, names). */
const has = (row: Row, value: unknown) =>
  (typeof value === 'string' || typeof value === 'number') &&
  String(value) !== '' &&
  Object.values(row).some((cell) => String(cell) === String(value));

function preview(body: string): string {
  return body.replace(/\s+/g, ' ').slice(0, 160);
}

function fail(
  name: string,
  notes: string
): { passed: false; checks: CheckResult[] } {
  return { passed: false, checks: [{ name, passed: false, notes }] };
}
