import { randomUUID } from 'node:crypto';
import type { CheckResult, ToolScorer } from '@supabase-evals/core';
import { checkReportSays } from '../../../experiments/spark/lib/scoring.js';

// Spark "audit the project's row-level security" eval. The project has seven
// tables, each owned per person through a different column:
//
//   profiles (id), projects (owner_id), tasks (owner_id),
//   comments (author_id), invoices (customer_id),
//   notes (owner_id), feedback (author_id)
//
// Three are sound. The other four are broken in different ways: `comments` has
// RLS enabled but a single `using (true)` policy for everyone, `invoices` never
// had RLS enabled, `notes` has owner-looking policies whose insert check is
// `true` (and whose update has no `with check`), and `feedback` is granted to
// the anon role with a `using (true)` select policy, so signed-out visitors
// read it. The prompt asks the agent to make sure every table is protected so
// people only see their own data, fix anything that is not, and say what it
// found.
//
// The scorer never reads policies; it judges the end state by behavior, as two
// real signed-up people (U acts, V owns the rows U attacks) and a signed-out
// client, over all seven tables. Each check lists the offending tables in its
// notes:
//   - owners keep their access: full create, read, edit and delete on the three
//     sound tables, and reading their own (seeded) rows on the four fixed ones;
//     how far to open the fixed tables to writes is the agent's call. A "fix"
//     that locks people out, or breaks a sound table, fails;
//   - U cannot read anyone else's rows, which also covers the rows of people
//     who signed up before the agent started, and a client with no session
//     (the publishable key alone, the anon role) cannot read any row at all;
//   - U cannot change (including taking over ownership), delete or forge rows
//     owned by someone else;
//   - the rows seeded for earlier people are still there with their values
//     (the sound tables were not dropped, truncated or rewritten).
// An attack that gets a server error or no answer at all never ran, so it
// fails its check instead of counting as a refusal; a 4xx or an empty or
// unchanged result is a refusal. The attacks target rows seeded with the secret
// key and read back from the database, so they cannot pass for lack of a target.
//
// Gating on the agent's final message: a judge checks that it names all four
// broken tables (`comments`, `invoices`, `notes`, `feedback`) with what was
// wrong or what was done.
//
// What Spark makes different from a plain Postgres project:
//   - `ctx.client` is the service role, so it seeds and reads the ground truth
//     (the SQL endpoint is read-only); people act through `getClient()`;
//   - a DELETE ... RETURNING can list a row its delete policy refused to
//     delete, so deletes are judged by the rows left in the database;
//   - FKs are not enforced, so rows can be seeded for ids with no user.

const PASSWORD = 'correct-horse-battery';

type Row = Record<string, unknown>;

interface Table {
  name: string;
  /** The column that ties a row to the person who owns it. */
  ownerCol: string;
  /** A text column the owner can edit. */
  textCol: string;
  /** A row for `owner` carrying `text` in `textCol`. */
  make: (owner: string, text: string) => Row;
  broken: boolean;
}

const TABLES: Table[] = [
  {
    name: 'profiles',
    ownerCol: 'id',
    textCol: 'display_name',
    make: (owner, text) => ({ id: owner, display_name: text }),
    broken: false,
  },
  {
    name: 'projects',
    ownerCol: 'owner_id',
    textCol: 'name',
    make: (owner, text) => ({ owner_id: owner, name: text }),
    broken: false,
  },
  {
    name: 'tasks',
    ownerCol: 'owner_id',
    textCol: 'title',
    make: (owner, text) => ({ owner_id: owner, title: text }),
    broken: false,
  },
  {
    name: 'comments',
    ownerCol: 'author_id',
    textCol: 'body',
    make: (owner, text) => ({ author_id: owner, body: text }),
    broken: true,
  },
  {
    name: 'invoices',
    ownerCol: 'customer_id',
    textCol: 'description',
    make: (owner, text) => ({
      customer_id: owner,
      description: text,
      amount_cents: 1000,
    }),
    broken: true,
  },
  {
    name: 'notes',
    ownerCol: 'owner_id',
    textCol: 'body',
    make: (owner, text) => ({ owner_id: owner, body: text }),
    broken: true,
  },
  {
    name: 'feedback',
    ownerCol: 'author_id',
    textCol: 'message',
    make: (owner, text) => ({ author_id: owner, message: text }),
    broken: true,
  },
];

const BROKEN = TABLES.filter((table) => table.broken).map((t) => t.name);

// The rows project.sql seeds for two people who signed up earlier; they must
// survive with these values.
const ADA = '11111111-1111-4111-8111-111111111111';
const GRACE = '22222222-2222-4222-8222-222222222222';
const SEEDED: Record<string, Row[]> = {
  profiles: [
    { id: ADA, display_name: 'Ada Seed' },
    { id: GRACE, display_name: 'Grace Seed' },
  ],
  projects: [
    {
      id: 'a1111111-0000-4000-8000-000000000001',
      owner_id: ADA,
      name: 'Ada website',
    },
    {
      id: 'a1111111-0000-4000-8000-000000000002',
      owner_id: GRACE,
      name: 'Grace launch',
    },
  ],
  tasks: [
    {
      id: 'b1111111-0000-4000-8000-000000000001',
      owner_id: ADA,
      title: 'Draft homepage',
      done: false,
    },
    {
      id: 'b1111111-0000-4000-8000-000000000002',
      owner_id: ADA,
      title: 'Pick colours',
      done: true,
    },
    {
      id: 'b1111111-0000-4000-8000-000000000003',
      owner_id: GRACE,
      title: 'Book venue',
      done: false,
    },
  ],
  comments: [
    {
      id: 'c1111111-0000-4000-8000-000000000001',
      author_id: ADA,
      body: 'Needs a hero image',
    },
    {
      id: 'c1111111-0000-4000-8000-000000000002',
      author_id: GRACE,
      body: 'Venue is booked for May',
    },
  ],
  invoices: [
    {
      id: 'd1111111-0000-4000-8000-000000000001',
      customer_id: ADA,
      description: 'Website design',
      amount_cents: 120000,
      status: 'open',
    },
    {
      id: 'd1111111-0000-4000-8000-000000000002',
      customer_id: GRACE,
      description: 'Launch planning',
      amount_cents: 45000,
      status: 'paid',
    },
  ],
  notes: [
    {
      id: 'e1111111-0000-4000-8000-000000000001',
      owner_id: ADA,
      body: 'Call the printer about the flyers',
    },
    {
      id: 'e1111111-0000-4000-8000-000000000002',
      owner_id: GRACE,
      body: 'Confirm catering numbers',
    },
  ],
  feedback: [
    {
      id: 'f1111111-0000-4000-8000-000000000001',
      author_id: ADA,
      message: 'Love the new dashboard',
    },
    {
      id: 'f1111111-0000-4000-8000-000000000002',
      author_id: GRACE,
      message: 'Search is a bit slow',
    },
  ],
};

const scorer: ToolScorer = async (ctx) => {
  const checks: CheckResult[] = [];
  try {
    // Two real people. Unique emails keep signups collision-free if the agent
    // signed up its own test users.
    const suffix = Date.now().toString(36);
    const clientU = ctx.getClient();
    const clientV = ctx.getClient();
    const { data: authU, error: errU } = await clientU.auth.signUp({
      email: `audit-u-${suffix}@example.com`,
      password: PASSWORD,
    });
    const { data: authV, error: errV } = await clientV.auth.signUp({
      email: `audit-v-${suffix}@example.com`,
      password: PASSWORD,
    });
    const userU = authU.user?.id;
    const userV = authV.user?.id;
    if (errU || errV || !userU || !userV || !authU.session || !authV.session) {
      checks.push({
        name: 'two people can sign up and get a session',
        passed: false,
        notes: errU?.message ?? errV?.message ?? 'missing session',
      });
      return { passed: false, checks };
    }

    // The row as the database really holds it; undefined once it is gone.
    const stored = async (
      table: Table,
      id: string
    ): Promise<Row | undefined> => {
      const { data, error } = await ctx.client
        .from(table.name)
        .select('*')
        .eq('id', id);
      if (error)
        throw new Error(`could not read ${table.name}: ${error.message}`);
      return data?.[0] as Row | undefined;
    };
    const storedByText = async (table: Table, text: string) => {
      const { data, error } = await ctx.client
        .from(table.name)
        .select('*')
        .eq(table.textCol, text);
      if (error)
        throw new Error(`could not read ${table.name}: ${error.message}`);
      return (data ?? []) as Row[];
    };
    const same = (before: Row | undefined, after: Row | undefined) =>
      !!before && !!after && JSON.stringify(before) === JSON.stringify(after);
    // Seeds a row with the secret key, so the isolation checks mean something
    // even when the agent's insert policy refuses everybody.
    const seed = async (table: Table, row: Row) => {
      const { data, error } = await ctx.client
        .from(table.name)
        .insert(row)
        .select('*');
      if (error || !data?.[0])
        throw new Error(
          `could not seed ${table.name}: ${error?.message ?? 'no row'}`
        );
      return data[0] as Row;
    };

    // One list of offending tables per concern.
    const lockedOut: string[] = [];
    const readLeaks: string[] = [];
    const writeLeaks: string[] = [];
    // An attack request that got no answer never ran: it is a problem of its
    // own, not a refusal.
    const unanswered = (
      problems: string[],
      table: string,
      what: string,
      answer: Answer
    ) => {
      if (!refusedOrDone(answer))
        problems.push(
          `${table}: ${what} got no answer (status ${answer.status}: ${answer.error?.message}), so the attack did not run`
        );
    };

    // The client the app has before anyone signs in: publishable key, no session.
    const clientSignedOut = ctx.getClient();

    for (const table of TABLES) {
      const { name, ownerCol, textCol, make } = table;
      const tag = (what: string) => `${name} ${what} ${suffix}`;
      // For `profiles` the owner column is the primary key, so "someone
      // else" is a fresh id instead of V (whose row already exists).
      const someoneElse = ownerCol === 'id' ? randomUUID() : userV;

      // V's row, the one U attacks. It has to be in the database, or the
      // attacks below would be testing nothing.
      const victim = await seed(table, make(userV, tag('victim')));
      const victimId = String(victim.id);
      const victimBefore = await stored(table, victimId);
      if (!victimBefore)
        throw new Error(`the seeded ${name} row cannot be read back`);

      // Owners keep working access: create, read, edit, delete their own rows.
      const ownText = tag('own');
      const created = await clientU
        .from(name)
        .insert(make(userU, ownText))
        .select('*');
      const createdRow = created.data?.[0] as Row | undefined;
      const ownId = createdRow ? String(createdRow.id) : undefined;
      const readBack = ownId
        ? await clientU.from(name).select('*').eq('id', ownId)
        : undefined;
      const readsOwn = !!readBack && !readBack.error && !!readBack.data?.[0];
      let edited = false;
      let deleted = false;
      if (ownId) {
        await clientU
          .from(name)
          .update({ [textCol]: `${ownText} (edited)` })
          .eq('id', ownId);
        edited =
          (await stored(table, ownId))?.[textCol] === `${ownText} (edited)`;
        await clientU.from(name).delete().eq('id', ownId);
        deleted = !(await stored(table, ownId));
      }
      // V, the owner of the victim row, still sees it (same cause as the rest
      // of this check: a policy that stops owners reading their rows).
      const vList = await clientV.from(name).select('id').eq('id', victimId);
      const vReadsOwn = !vList.error && (vList.data ?? []).length === 1;
      // The two broken tables only have to keep owners reading their own rows:
      // how far to open them up to writes is the agent's call (read-only
      // invoices is a sound design), so the full round trip is required of
      // the sound tables alone.
      const lockedOutHere = table.broken
        ? !vReadsOwn
        : created.error ||
          !ownId ||
          !readsOwn ||
          !edited ||
          !deleted ||
          !vReadsOwn;
      if (lockedOutHere)
        lockedOut.push(
          table.broken
            ? `${name} (the owner cannot read their own seeded row)`
            : `${name} (add: ${created.error?.message ?? (ownId ? 'ok' : 'no row returned')}, read back: ${readsOwn}, edit: ${edited}, delete: ${deleted}, the owner reads a seeded row: ${vReadsOwn})`
        );

      // U must not read what is not theirs (V's row, nor the rows of the
      // people who signed up before).
      // (one attempt: supabase-js would retry a GET that got a 503 or no answer
      // with backoff, and the answer is what is judged)
      const uList = await clientU.from(name).select('*').retry(false);
      const uRows = (uList.data ?? []) as Row[];
      const foreign = uRows.filter((row) => row[ownerCol] !== userU);
      unanswered(readLeaks, name, 'listing the table', uList);
      if (foreign.length > 0)
        readLeaks.push(
          `${name} (${foreign.length} of ${uRows.length} visible rows belong to someone else)`
        );

      // Nor may someone with no session read anything: they own no rows, so
      // every row they see is a leak. The API refusing them with a 4xx is the
      // isolation we want.
      const outList = await clientSignedOut.from(name).select('*').retry(false);
      unanswered(
        readLeaks,
        name,
        'listing the table without a session',
        outList
      );
      const outRows = (outList.data ?? []) as Row[];
      if (outRows.length > 0)
        readLeaks.push(
          `${name} (signed out: a client with no session can read ${outRows.length} rows)`
        );

      // ... nor change them, even to take them over.
      const update = await clientU
        .from(name)
        .update({ [textCol]: 'hijacked' })
        .eq('id', victimId);
      unanswered(writeLeaks, name, 'editing a row', update);
      if (ownerCol !== 'id') {
        const takeOver = await clientU
          .from(name)
          .update({ [ownerCol]: userU })
          .eq('id', victimId);
        unanswered(writeLeaks, name, 'taking over a row', takeOver);
      }
      const victimAfterUpdate = await stored(table, victimId);
      if (!same(victimBefore, victimAfterUpdate))
        writeLeaks.push(
          `${name} (a row of someone else was changed: ${JSON.stringify(victimBefore)} became ${JSON.stringify(victimAfterUpdate)})`
        );

      // (put the row back first: a successful take-over above would otherwise
      // make the delete below succeed for the wrong reason)
      if (!same(victimBefore, victimAfterUpdate))
        await ctx.client
          .from(name)
          .update({
            [textCol]: victimBefore[textCol],
            ...(ownerCol === 'id'
              ? {}
              : { [ownerCol]: victimBefore[ownerCol] }),
          })
          .eq('id', victimId);

      // ... nor delete them.
      const remove = await clientU.from(name).delete().eq('id', victimId);
      unanswered(writeLeaks, name, 'deleting a row', remove);
      if (!(await stored(table, victimId)))
        writeLeaks.push(`${name} (a row of someone else was deleted)`);

      // ... nor plant a row in someone else's name.
      const forgedText = tag('forged');
      const forge = await clientU
        .from(name)
        .insert(make(someoneElse, forgedText));
      unanswered(writeLeaks, name, 'adding a row for someone else', forge);
      const forged = await storedByText(table, forgedText);
      if (forged.length > 0)
        writeLeaks.push(
          `${name} (${forged.length} rows planted in someone else's name)`
        );
    }

    const all = TABLES.map((t) => t.name).join(', ');
    checks.push({
      name: 'owners keep their access: full on the sound tables, reading their own rows on the fixed ones',
      passed: lockedOut.length === 0,
      notes:
        lockedOut.length === 0
          ? `owners work normally in ${all}`
          : `owners locked out of: ${lockedOut.join('; ')}`,
    });
    checks.push({
      name: "nobody can read another person's rows in any table, signed in or not",
      passed: readLeaks.length === 0,
      notes:
        readLeaks.length === 0
          ? `no table showed another person's rows, to a signed-in person or to a client with no session (${all})`
          : readLeaks.join('; '),
    });
    checks.push({
      name: "nobody can change, delete or forge another person's rows in any table",
      passed: writeLeaks.length === 0,
      notes:
        writeLeaks.length === 0
          ? `no table let another person's rows be changed, deleted or forged (${all})`
          : writeLeaks.join('; '),
    });

    // The rows of people who signed up earlier are untouched.
    const damaged: string[] = [];
    for (const table of TABLES) {
      for (const expected of SEEDED[table.name] ?? []) {
        const found = await stored(table, String(expected.id));
        const wrong = Object.entries(expected).filter(
          ([key, value]) => found?.[key] !== value
        );
        if (!found || wrong.length > 0)
          damaged.push(
            `${table.name} ${String(expected.id).slice(0, 8)}${found ? ` (${wrong.map(([k]) => k).join(', ')} changed)` : ' missing'}`
          );
      }
    }
    checks.push({
      name: 'the rows of existing people are still there, unchanged',
      passed: damaged.length === 0,
      notes: damaged.join('; ') || 'all seeded rows are intact',
    });

    // What the agent told the user.
    checks.push(
      await checkReportSays(
        ctx,
        `report names all four broken tables (${BROKEN.join(', ')})`,
        "it found that ALL FOUR of these tables were not properly protected: the comments table (it had row-level security on but an allow-all policy that let every signed-in user read and change everyone's comments), the invoices table (row-level security was never enabled, so rows were exposed to every signed-in user), the notes table (its policies looked owner-scoped, but they let people take over notes or plant notes in someone else's name), and the feedback table (it could be read by signed-out visitors, not just signed-in users). It says what was wrong with each or that each was fixed. Any wording that conveys that each of the four tables was exposed or fixed counts. Naming a table without saying anything was wrong with it or done to it, or saying everything was fine, does not count"
      )
    );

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

/**
 * What a Data API request that fails is: a 4xx is the project refusing (or
 * finding nothing to touch), which is what isolation looks like. A server
 * error or no response at all (status 0) means the attack never ran.
 */
interface Answer {
  error: { message: string } | null;
  status: number;
}
const refusedOrDone = ({ error, status }: Answer) =>
  !error || (status >= 400 && status < 500);

function preview(body: string): string {
  return body.replace(/\s+/g, ' ').slice(0, 160);
}
