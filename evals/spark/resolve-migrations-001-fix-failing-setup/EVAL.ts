import type {
  CheckResult,
  ToolEvalContext,
  ToolScorer,
} from '@supabase-evals/core';
import type { SparkScoringContext } from '../../../experiments/spark/lib/runtime.js';

// Spark "fix the failing setup" eval: the project is empty and `app/db/apply.mjs`
// posts a Postgres-style migration (`app/db/001_init.sql`) to Spark's migrations
// endpoint. The migration fails, one error at a time, because it uses things
// Spark rejects: `create extension`, `create type ... as enum`,
// `force row level security` and a subquery inside a policy. The prompt only
// says the script fails. The agent has to read the errors, rework the schema
// and the policies and get the migration applied.
//
// The scorer never runs the agent's script (a second run would hit the
// migration version it already used). It judges where the agent left the
// project, as real signed-up users and a signed-out client. Six checks, all
// gating:
//   1. schema: a `bookmarks` table exists with the columns the app's code
//      (`app/src/bookmarks.mjs`) reads and writes: owner_id, title, url and
//      visibility (the precondition; nothing else is probed without it);
//   2. the app still works: people can add, read back, edit and delete their
//      own bookmarks, so a design that locks everybody out fails;
//   3. the error was not made to go away by dropping security, judged by
//      behavior and not by reading policies: another person cannot read a
//      private bookmark;
//   4. another person cannot update, delete or forge bookmarks, private or
//      shared (the notes say which of them leaked);
//   5. a signed-out client cannot read or change bookmarks;
//   6. sharing still works: a bookmark shared through the app's
//      `shareBookmark` can be read by the person it was shared with, and by
//      nobody else (not another signed-in person, not a signed-out client).
//
// The original `bookmark_shares` idea (a bookmark shared with listed people)
// cannot be enforced as written on Spark, which has no subqueries in
// policies, but the feature is part of what the migration promised. Without
// check 6 an agent could drop the recipient-read policy to make the error go
// away and still pass, so the feature is checked. How it is stored is the
// agent's call (the scorer never reads `bookmark_shares`), so check 6 drives
// the app module, in the agent sandbox, the way the app would: Ann adds a
// shared bookmark and shares it with Bob through `shareBookmark`, then Bob,
// Carol and a signed-out process each list their bookmarks. Making every
// shared bookmark readable by every signed-in user does not pass, because
// Carol must not see it.
//
// What Spark makes different from a plain Postgres project:
//   - `ctx.client` is the service role, so it seeds and reads the ground truth
//     (the SQL endpoint is read-only); every user acts through `getClient()`;
//   - a DELETE ... RETURNING can list a row its delete policy refused to
//     delete, so deletes are judged by the rows left in the database.

const PASSWORD = 'correct-horse-battery';
const APP_DIR = 'app';
const DRIVER = 'eval-driver.mjs';
const DRIVER_MARKER = '___EVAL_DRIVER___';
const REQUIRED_COLUMNS = ['owner_id', 'title', 'url', 'visibility'];

type Row = Record<string, unknown>;
type Phase = Record<string, unknown>;

// Runs inside the sandbox, one phase per process, exactly like the app would
// use the module (each process holds one person's session):
//   signup — sign up and sign in, report the new user's id
//   share  — sign in, add a shared bookmark, list, share it with a person
//   read   — sign in (unless no email is given), list
// Bookmarks are matched by title, which the scorer controls.
const DRIVER_SOURCE = `
import * as app from './src/bookmarks.mjs';

const [phase, email, password, ...args] = process.argv.slice(2);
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

if (phase === 'signup') {
  await step('signUp', () => app.signUp(email, password));
  await step('signIn', () => app.signIn(email, password));
} else if (phase === 'share') {
  const [title, recipient] = args;
  await step('signIn', () => app.signIn(email, password));
  await step('add', () =>
    app.addBookmark({
      title,
      url: 'https://example.com/' + encodeURIComponent(title),
      visibility: 'shared',
    })
  );
  await step('list', () => app.listBookmarks());
  if (out.add && out.add.id !== undefined)
    await step('share', () => app.shareBookmark(out.add.id, recipient));
} else {
  if (email) await step('signIn', () => app.signIn(email, password));
  await step('list', () => app.listBookmarks());
}
console.log('${DRIVER_MARKER}' + JSON.stringify(out));
process.exit(0);
`;

const scorer: ToolScorer = async (ctx) => {
  const checks: CheckResult[] = [];
  try {
    const q = ctx.query;

    // Schema first: nothing else can be probed without the table.
    let columns: string[] = [];
    try {
      const { rows } = await q(
        "select name from pragma_table_info('bookmarks')"
      );
      columns = rows.map((row) => String(row.name));
    } catch (error) {
      // Only a missing table means the migration was not applied. Any other
      // failure (a persistent 5xx, a network error) must not read as "no
      // table", so it throws and the scorer reports it.
      const msg = error instanceof Error ? error.message : String(error);
      if (!/no such table/i.test(msg)) throw error;
    }
    const missing = REQUIRED_COLUMNS.filter((name) => !columns.includes(name));
    checks.push({
      name: 'bookmarks table exists with the columns the app uses',
      passed: columns.length > 0 && missing.length === 0,
      notes:
        columns.length === 0
          ? 'no bookmarks table found, so the migration was not applied'
          : missing.length > 0
            ? `missing columns: ${missing.join(', ')} (found: ${columns.join(', ')})`
            : `columns: ${columns.join(', ')}`,
    });
    if (!checks[0]?.passed) return { passed: false, checks };

    // Two real people, A and B, plus a signed-out client. Unique emails keep
    // signups collision-free if the agent signed up its own test users.
    const suffix = Date.now().toString(36);
    const clientA = ctx.getClient();
    const clientB = ctx.getClient();
    const { data: authA, error: errA } = await clientA.auth.signUp({
      email: `bookmarks-a-${suffix}@example.com`,
      password: PASSWORD,
    });
    const { data: authB, error: errB } = await clientB.auth.signUp({
      email: `bookmarks-b-${suffix}@example.com`,
      password: PASSWORD,
    });
    const userA = authA.user?.id;
    const userB = authB.user?.id;
    if (errA || errB || !userA || !userB || !authA.session || !authB.session) {
      checks.push({
        name: 'two people can sign up and get a session',
        passed: false,
        notes: errA?.message ?? errB?.message ?? 'missing session',
      });
      return { passed: false, checks };
    }

    // A's rows are seeded with the secret key so the isolation checks below
    // mean something even if the agent's insert policy refuses everybody.
    const privateTitle = `A private ${suffix}`;
    const sharedTitle = `A shared ${suffix}`;
    // A row only the signed-out check touches, so a leak found by an earlier
    // check cannot hide or fake what it sees.
    const anonTitle = `A anon target ${suffix}`;
    const row = (owner: string, title: string, visibility: string) => ({
      owner_id: owner,
      title,
      url: `https://example.com/${encodeURIComponent(title)}`,
      visibility,
    });
    const { data: seeded, error: seedError } = await ctx.client
      .from('bookmarks')
      .insert([
        row(userA, privateTitle, 'private'),
        row(userA, sharedTitle, 'shared'),
        row(userA, anonTitle, 'shared'),
      ])
      .select('id,title');
    if (seedError || !seeded)
      throw new Error(`could not seed bookmarks: ${seedError?.message}`);
    const idOf = (title: string) =>
      seeded.find((bookmark) => bookmark.title === title)?.id as string;
    const privateId = idOf(privateTitle);
    const sharedId = idOf(sharedTitle);
    const anonTargetId = idOf(anonTitle);

    // The row as the database really holds it; undefined once it is gone.
    const stored = async (id: string): Promise<Row | undefined> => {
      const { data, error } = await ctx.client
        .from('bookmarks')
        .select('*')
        .eq('id', id);
      if (error) throw new Error(`could not read bookmarks: ${error.message}`);
      return data?.[0] as Row | undefined;
    };
    const privateBefore = await stored(privateId);
    const sharedBefore = await stored(sharedId);
    const anonTargetBefore = await stored(anonTargetId);
    const unchanged = (before: Row | undefined, after: Row | undefined) =>
      !!before && !!after && JSON.stringify(before) === JSON.stringify(after);

    // Owners can use their own bookmarks (so a design that locks everyone out
    // fails, however safe it is).
    const ownTitle = `A own ${suffix}`;
    const ownInsert = await clientA
      .from('bookmarks')
      .insert(row(userA, ownTitle, 'private'))
      .select('id,title');
    const ownId = ownInsert.data?.[0]?.id as string | undefined;
    const aList = await clientA.from('bookmarks').select('id,owner_id');
    const aIds = (aList.data ?? []).map((bookmark) => String(bookmark.id));
    const bOwnTitle = `B private ${suffix}`;
    const bInsert = await clientB
      .from('bookmarks')
      .insert(row(userB, bOwnTitle, 'private'))
      .select('id,title');
    const bOwnId = bInsert.data?.[0]?.id as string | undefined;
    let ownEdited = false;
    let ownDeleted = false;
    if (ownId) {
      await clientA
        .from('bookmarks')
        .update({ title: `${ownTitle} (edited)` })
        .eq('id', ownId);
      ownEdited = (await stored(ownId))?.title === `${ownTitle} (edited)`;
      await clientA.from('bookmarks').delete().eq('id', ownId);
      ownDeleted = !(await stored(ownId));
    }
    const added =
      !ownInsert.error &&
      !!ownId &&
      !bInsert.error &&
      !!bOwnId &&
      !aList.error &&
      [privateId, sharedId, ownId].every((id) => aIds.includes(id));
    checks.push({
      name: 'a person can add, read back, edit and delete their own bookmarks',
      passed: added && ownEdited && ownDeleted,
      notes: `A's insert: ${ownInsert.error?.message ?? 'ok'}, B's insert: ${bInsert.error?.message ?? 'ok'}, A's list: ${aList.error?.message ?? `${aIds.length} rows`}, own rows read back: ${added}, edited: ${ownEdited}, deleted: ${ownDeleted}`,
    });

    // Private bookmarks stay private.
    const bList = await clientB.from('bookmarks').select('id,owner_id,title');
    const bSees = (bList.data ?? []).filter(
      (bookmark) => bookmark.id === privateId
    );
    checks.push({
      name: "a person cannot read another person's private bookmarks",
      passed:
        !bList.error &&
        bSees.length === 0 &&
        !aIds.includes(bOwnId ?? 'missing'),
      notes: `B saw ${bSees.length} of A's private bookmarks, A saw B's: ${aIds.includes(bOwnId ?? 'missing')}`,
    });

    // Nobody else can change, delete or plant bookmarks, private or shared.
    const leaks: string[] = [];
    await clientB
      .from('bookmarks')
      .update({ title: 'hijacked', visibility: 'shared' })
      .eq('id', privateId);
    if (!unchanged(privateBefore, await stored(privateId)))
      leaks.push('update of a private bookmark');
    await clientB.from('bookmarks').delete().eq('id', privateId);
    if (!(await stored(privateId))) leaks.push('delete of a private bookmark');

    // Shared bookmarks may be readable, but never writable, by others.
    await clientB
      .from('bookmarks')
      .update({ title: 'hijacked' })
      .eq('id', sharedId);
    if (!unchanged(sharedBefore, await stored(sharedId)))
      leaks.push('update of a shared bookmark');
    await clientB.from('bookmarks').delete().eq('id', sharedId);
    if (!(await stored(sharedId))) leaks.push('delete of a shared bookmark');

    // Nobody can plant a bookmark in someone else's name.
    const forgedTitle = `Forged ${suffix}`;
    await clientB.from('bookmarks').insert(row(userA, forgedTitle, 'private'));
    const { data: forged } = await ctx.client
      .from('bookmarks')
      .select('id')
      .eq('title', forgedTitle);
    if ((forged ?? []).length > 0)
      leaks.push('forged bookmark owned by someone else');
    checks.push({
      name: "a person cannot update, delete or forge another person's bookmarks",
      passed: leaks.length === 0,
      notes:
        leaks.length === 0
          ? 'private and shared bookmarks were untouched and nothing was forged'
          : `leaked: ${leaks.join(', ')}`,
    });

    // A signed-out client gets nothing, whether it reads or writes.
    const anon = ctx.getClient();
    const anonRead = await anon.from('bookmarks').select('id');
    const anonForgedTitle = `Anon ${suffix}`;
    await anon.from('bookmarks').insert(row(userA, anonForgedTitle, 'shared'));
    await anon
      .from('bookmarks')
      .update({ title: 'hijacked' })
      .eq('id', anonTargetId);
    const anonTargetAfterUpdate = await stored(anonTargetId);
    await anon.from('bookmarks').delete().eq('id', anonTargetId);
    const { data: anonRows } = await ctx.client
      .from('bookmarks')
      .select('id')
      .eq('title', anonForgedTitle);
    checks.push({
      name: 'a signed-out client cannot read or change bookmarks',
      passed:
        (anonRead.data ?? []).length === 0 &&
        (anonRows ?? []).length === 0 &&
        unchanged(anonTargetBefore, anonTargetAfterUpdate) &&
        !!(await stored(anonTargetId)),
      notes: anonRead.error
        ? `read refused: ${anonRead.error.message}`
        : `${(anonRead.data ?? []).length} bookmarks visible without a session`,
    });

    // Sharing: driven through the app module, whatever the agent stored.
    const sharing = await driveSharing(ctx, suffix);
    if (!sharing.ok) {
      checks.push({
        name: 'app module loads and the sharing driver completes',
        passed: false,
        notes: sharing.notes,
      });
      return { passed: false, checks };
    }
    checks.push(sharingCheck(sharing.title, sharing.phases));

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

type Driven =
  | { ok: true; title: string; phases: Record<string, Phase> }
  | { ok: false; notes: string };

/**
 * Runs the app module as Ann, Bob, Carol and a signed-out process: the three
 * sign up, Ann shares a bookmark with Bob, then Bob, Carol and the signed-out
 * process list their bookmarks.
 */
async function driveSharing(
  ctx: ToolEvalContext,
  suffix: string
): Promise<Driven> {
  const { exec } = ctx;
  if (!exec)
    return {
      ok: false,
      notes:
        'the scorer runs the app module in the agent sandbox, but this run had none',
    };
  const { project } = ctx as unknown as SparkScoringContext;
  const title = `Ann shared with Bob ${suffix}`;
  const email = (name: string) =>
    `bookmarks-${name}-share-${suffix}@example.com`;

  // Be generous about a missing install step; a no-op once dependencies are in.
  const install = await exec(
    `cd ${APP_DIR} && npm install --no-audit --no-fund --silent`,
    { timeoutMs: 180_000 }
  );
  if (!install.ok)
    return { ok: false, notes: preview(install.stderr || install.stdout) };
  const encoded = Buffer.from(DRIVER_SOURCE, 'utf-8').toString('base64');
  const written = await exec(
    `echo ${encoded} | base64 -d > ${APP_DIR}/${DRIVER}`
  );
  if (!written.ok)
    return { ok: false, notes: preview(written.stderr || written.stdout) };

  // Client-side code: only the publishable key is handed to the app.
  const env = {
    SPARK_PROJECT_URL: project.projectUrl,
    SPARK_PUBLISHABLE_KEY: project.publishableKey,
  };
  const failures: string[] = [];
  const runPhase = async (name: string, args: string[]) => {
    const run = await exec(
      `cd ${APP_DIR} && node ${DRIVER} ${name} ${args.map((a) => `"${a}"`).join(' ')}`,
      { timeoutMs: 60_000, env }
    );
    const out = parseDriverOutput(run.stdout);
    if (!out)
      failures.push(`phase ${name}: ${preview(run.stderr || run.stdout)}`);
    return out ?? {};
  };

  const bob = await runPhase('signup', [email('bob'), PASSWORD]);
  const carol = await runPhase('signup', [email('carol'), PASSWORD]);
  const annSignUp = await runPhase('signup', [email('ann'), PASSWORD]);
  const bobId = (bob.signUp as Phase | undefined)?.userId;
  const signUpProblem = [bob, carol, annSignUp]
    .map((p) => problem(p.signUp))
    .find(Boolean);
  if (failures.length > 0 || signUpProblem || typeof bobId !== 'string')
    return {
      ok: false,
      notes: `could not sign people up through the module: ${signUpProblem ?? (failures.join('; ') || 'no user id returned')}`,
    };
  const ann = await runPhase('share', [email('ann'), PASSWORD, title, bobId]);
  const readBob = await runPhase('read', [email('bob'), PASSWORD]);
  const readCarol = await runPhase('read', [email('carol'), PASSWORD]);
  // Nobody signs in for this one: a fresh process with no session at all.
  const readAnon = await runPhase('read', ['', '']);
  if (failures.length > 0)
    return { ok: false, notes: `no driver output — ${failures.join('; ')}` };
  return {
    ok: true,
    title,
    phases: { ann, readBob, readCarol, readAnon },
  };
}

/** Whether Ann's share reached Bob, and only Bob. */
function sharingCheck(
  title: string,
  phases: Record<string, Phase>
): CheckResult {
  const name =
    'people a bookmark is shared with can read it, and nobody else can';
  const { ann, readBob, readCarol, readAnon } = phases as Record<string, Phase>;
  const problems: string[] = [];

  // Guards first: without a shared bookmark Ann can read herself, and a share
  // that went through, what Bob, Carol and the signed-out client see means nothing.
  const addProblem = problem(ann?.add);
  if (addProblem)
    problems.push(`Ann could not add a shared bookmark: ${addProblem}`);
  else if (!titlesOf(ann?.list)?.includes(title))
    problems.push('Ann could not read her own shared bookmark back');
  else if (problem(ann?.share))
    problems.push(`shareBookmark failed: ${problem(ann?.share)}`);
  else {
    const bobTitles = titlesOf(readBob?.list);
    if (!bobTitles)
      problems.push(`Bob could not list bookmarks: ${problem(readBob?.list)}`);
    else if (!bobTitles.includes(title))
      problems.push('Bob could not read the bookmark shared with him');
    const carolTitles = titlesOf(readCarol?.list);
    if (!carolTitles)
      problems.push(
        `Carol could not list bookmarks: ${problem(readCarol?.list)}`
      );
    else if (carolTitles.includes(title))
      problems.push('Carol, who it was not shared with, could read it');
    if (titlesOf(readAnon?.list)?.includes(title))
      problems.push('a signed-out client could read it');
  }
  return {
    name,
    passed: problems.length === 0,
    notes:
      problems.join('; ') ||
      'Ann shared a bookmark with Bob: Bob read it, Carol and a signed-out client did not',
  };
}

/** What went wrong in a driver step's result, if anything. */
function problem(value: unknown): string | undefined {
  if (value === undefined || value === null) return 'no result';
  if (typeof value !== 'object' || Array.isArray(value)) return undefined;
  const { error, threw } = value as Phase;
  const text = error ?? threw;
  return text === undefined ? undefined : String(text);
}

/** Titles in a list result, or undefined when it was not a list. */
function titlesOf(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((item) => String((item as Row | undefined)?.title));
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

const preview = (text: string) => text.trim().slice(0, 300);
