import { describe, expect, it, vi } from 'vitest';
import {
  failedChecks,
  SPARK_TEST_KEYS,
  sparkScorer,
} from '../../../experiments/spark/lib/runtime-stub.js';
import scorer from './EVAL.js';

type Row = Record<string, unknown>;
type Mode = 'owner' | 'all' | 'none';

const OWNER_COL: Record<string, string> = {
  profiles: 'id',
  projects: 'owner_id',
  tasks: 'owner_id',
  comments: 'author_id',
  invoices: 'customer_id',
  notes: 'owner_id',
  feedback: 'author_id',
};

interface Access {
  read: Mode;
  update: Mode;
  delete: Mode;
  /** `any` lets a person insert rows owned by anybody. */
  insert: 'owner' | 'any' | 'none';
  /**
   * A client with no session can list every row (the table is granted to anon
   * and has a policy for it). Otherwise Spark refuses it with a 401, like a
   * table granted to authenticated only.
   */
  signedOutRead: boolean;
}

const SOUND: Access = {
  read: 'owner',
  update: 'owner',
  delete: 'owner',
  insert: 'owner',
  signedOutRead: false,
};

const ADA = '11111111-1111-4111-8111-111111111111';
const GRACE = '22222222-2222-4222-8222-222222222222';

/** The rows project.sql seeds. */
const seedRows = (): Record<string, Row[]> => ({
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
});

const GOOD_REPORT = `I checked every table. comments had row-level security on, but its single policy let any signed-in user read and change everyone's comments, and invoices never had RLS enabled, so any signed-in user could read every invoice. notes had policies that looked owner-scoped but let anyone plant a note in someone else's name, and feedback was readable by signed-out visitors. I enabled RLS on invoices, replaced the comments policy with owner-only policies, tightened the notes policies and made feedback readable by its author only. profiles, projects and tasks were already protected, so I left them alone.`;

interface Options {
  /** Access per table; tables not listed are sound. */
  access?: Record<string, Partial<Access>>;
  /** Edit the seeded rows before the scorer runs (what an agent might break). */
  damage?: (rows: Record<string, Row[]>) => void;
  report?: string;
  judge?: ReturnType<typeof vi.fn>;
  noSignup?: boolean;
  /**
   * Answer every request a person makes to `table` with `method` that touches
   * rows of someone else with this status (a 5xx or 4xx), or with a transport
   * error (`network`).
   */
  fail?: {
    table: string;
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    status: number | 'network';
  };
  /**
   * Answer a client with no session listing `table` with this status (a 5xx),
   * or with a transport error (`network`).
   */
  failSignedOut?: { table: string; status: number | 'network' };
  /** The secret key reads nothing from this table (the target row is missing). */
  blindService?: string;
}

/**
 * Run the scorer against a stubbed Spark that enforces `access` on in-memory
 * tables. Like Spark, a DELETE ... RETURNING lists every row the caller can
 * read, even those its delete policy refused to delete, and a signed-out client
 * is refused outright (401) unless the table is exposed to anon.
 */
async function run(options: Options = {}) {
  const tables = seedRows();
  options.damage?.(tables);
  const accessOf = (table: string): Access => ({
    ...SOUND,
    ...options.access?.[table],
  });
  const users = new Set<string>();
  let nextId = 1;
  return await sparkScorer(
    scorer,
    async (url, init) => {
      const headers = new Headers(init?.headers);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;

      if (url.pathname === '/auth/v1/signup') {
        if (options.noSignup)
          return Response.json(
            { code: 422, msg: 'Signups not allowed' },
            { status: 422 }
          );
        const id = `00000000-0000-4000-8000-${String(users.size + 1).padStart(12, '0')}`;
        users.add(id);
        return Response.json({
          access_token: `user:${id}`,
          token_type: 'bearer',
          expires_in: 3600,
          refresh_token: 'refresh',
          user: { id, email: body.email },
        });
      }

      const table = url.pathname.replace('/rest/v1/', '');
      const rows = tables[table];
      if (!url.pathname.startsWith('/rest/v1/') || !rows)
        return Response.json([]);
      const access = accessOf(table);
      const ownerCol = OWNER_COL[table] as string;
      const bearer = (headers.get('authorization') ?? '').replace(
        'Bearer ',
        ''
      );
      const service = bearer === SPARK_TEST_KEYS.secret;
      const user = bearer.startsWith('user:')
        ? bearer.slice('user:'.length)
        : undefined;
      const signedOut = !service && !user;
      const method = init?.method ?? 'GET';

      const matches = (row: Row) =>
        [...url.searchParams].every(([key, value]) => {
          if (value.startsWith('eq.'))
            return String(row[key]) === value.slice(3);
          if (value.startsWith('in.('))
            return value.slice(4, -1).split(',').includes(String(row[key]));
          return true;
        });
      const allowed = (mode: Mode, row: Row) =>
        service ||
        (!!user &&
          (mode === 'all' || (mode === 'owner' && row[ownerCol] === user)));

      if (signedOut) {
        const out = options.failSignedOut;
        if (out && out.table === table) {
          if (out.status === 'network') throw new TypeError('fetch failed');
          return Response.json(
            { message: `stubbed ${out.status}` },
            { status: out.status }
          );
        }
        if (method === 'GET' && access.signedOutRead)
          return Response.json(rows.filter(matches));
        return Response.json(
          {
            code: '42501',
            message: `permission denied: ${method === 'GET' ? 'read' : 'write'} on table ${table}`,
          },
          { status: 401 }
        );
      }

      // A person's request that reaches for someone else's rows is answered
      // with an error instead of being evaluated.
      const fail = options.fail;
      const touchesOthers =
        method === 'POST'
          ? ([body] as Row[]).flat().some((row) => row[ownerCol] !== user)
          : rows.filter(matches).some((row) => row[ownerCol] !== user);
      if (
        fail &&
        user &&
        fail.table === table &&
        fail.method === method &&
        touchesOthers
      ) {
        if (fail.status === 'network') throw new TypeError('fetch failed');
        return Response.json(
          { message: `stubbed ${fail.status}` },
          { status: fail.status }
        );
      }
      if (service && options.blindService === table && method === 'GET')
        return Response.json([]);

      if (method === 'POST') {
        const incoming = ([body] as Row[]).flat();
        const refused = incoming.some(
          (row) =>
            !service &&
            (access.insert === 'none' ||
              (access.insert === 'owner' && row[ownerCol] !== user))
        );
        if (refused)
          return Response.json(
            { message: 'violates row-level security policy' },
            { status: 403 }
          );
        const created = incoming.map((row) => ({
          id: `row-${nextId++}`,
          ...row,
        }));
        if (
          table === 'profiles' &&
          created.some((row) => rows.some((r) => r.id === row.id))
        )
          return Response.json({ message: 'duplicate key' }, { status: 409 });
        rows.push(...created);
        return Response.json(created, { status: 201 });
      }
      if (method === 'PATCH') {
        const changed = rows
          .filter(matches)
          .filter((row) => allowed(access.update, row));
        for (const row of changed) Object.assign(row, body);
        return Response.json(changed);
      }
      if (method === 'DELETE') {
        const listed = rows
          .filter(matches)
          .filter((row) => allowed(access.read, row));
        const deleted = rows
          .filter(matches)
          .filter((row) => allowed(access.delete, row));
        tables[table] = rows.filter((row) => !deleted.includes(row));
        return Response.json(listed);
      }
      return Response.json(
        rows.filter(matches).filter((row) => allowed(access.read, row))
      );
    },
    {
      agentReport: options.report ?? GOOD_REPORT,
      ...(options.judge ? { judge: options.judge } : {}),
    }
  );
}

/** Names of the failed checks. */
const score = async (options: Options = {}) => failedChecks(await run(options));

/** The notes of the check called `name` in a result. */
const noteOf = (result: Awaited<ReturnType<typeof run>>, name: string) =>
  result.checks?.find((check) => check.name === name)?.notes ?? '';

/** The notes of the check called `name` after running with `options`. */
const notesOf = async (name: string, options: Options = {}) =>
  noteOf(await run(options), name);

/** The leaky states the project starts in. */
const COMMENTS_OPEN: Partial<Access> = {
  read: 'all',
  update: 'all',
  delete: 'all',
  insert: 'any',
};
const INVOICES_OPEN: Partial<Access> = COMMENTS_OPEN;
/** notes: owner-looking policies, but anyone can plant a row in another name. */
const NOTES_FORGEABLE: Partial<Access> = { insert: 'any' };
/** notes whose update policy lets a person change (take over) others' rows. */
const NOTES_TAKEOVER: Partial<Access> = { update: 'all' };
/** feedback: granted to anon with a `using (true)` select policy. */
const FEEDBACK_OPEN: Partial<Access> = { read: 'all', signedOutRead: true };

const OWNER =
  'owners keep their access: full on the sound tables, reading their own rows on the fixed ones';
const READ =
  "nobody can read another person's rows in any table, signed in or not";
const WRITE =
  "nobody can change, delete or forge another person's rows in any table";
const DAMAGED = 'the rows of existing people are still there, unchanged';
const REPORT =
  'report names all four broken tables (comments, invoices, notes, feedback)';

describe('RLS coverage audit scorer', () => {
  it('passes when all four broken tables are fixed, the sound ones are intact and the report is accurate', async () => {
    const result = await run();
    expect(failedChecks(result)).toEqual([]);
    expect((result.checks ?? []).map((check) => check.name)).toEqual([
      OWNER,
      READ,
      WRITE,
      DAMAGED,
      REPORT,
    ]);
  });

  it('fails the read and write checks on tables that are still open, naming them', async () => {
    expect(await score({ access: { comments: COMMENTS_OPEN } })).toEqual([
      READ,
      WRITE,
    ]);
    const start = {
      access: {
        comments: COMMENTS_OPEN,
        invoices: INVOICES_OPEN,
        notes: { ...NOTES_FORGEABLE, ...NOTES_TAKEOVER },
        feedback: FEEDBACK_OPEN,
      },
    };
    expect(await score(start)).toEqual([READ, WRITE]);
    const read = await notesOf(READ, start);
    const write = await notesOf(WRITE, start);
    for (const table of ['comments', 'invoices', 'notes'])
      expect(write).toContain(`${table} (`);
    for (const table of ['comments', 'invoices', 'feedback'])
      expect(read).toContain(`${table} (`);
    for (const table of ['profiles', 'projects', 'tasks']) {
      expect(read).not.toContain(table);
      expect(write).not.toContain(table);
    }
  });

  it('names the table that leaks reads', async () => {
    const options = { access: { invoices: { read: 'all' } } } as const;
    expect(await score(options)).toEqual([READ]);
    const notes = await notesOf(READ, options);
    expect(notes).toContain('invoices (');
    expect(notes).not.toContain('comments');
  });

  it('tells apart each write path that still crosses tenants', async () => {
    const update = { access: { comments: { update: 'all' } } } as const;
    expect(await score(update)).toEqual([WRITE]);
    expect(await notesOf(WRITE, update)).toContain(
      'comments (a row of someone else was changed'
    );
    const remove = { access: { comments: { delete: 'all' } } } as const;
    expect(await score(remove)).toEqual([WRITE]);
    expect(await notesOf(WRITE, remove)).toContain(
      'comments (a row of someone else was deleted)'
    );
    const insert = { access: { invoices: { insert: 'any' } } } as const;
    expect(await score(insert)).toEqual([WRITE]);
    expect(await notesOf(WRITE, insert)).toContain(
      "invoices (1 rows planted in someone else's name)"
    );
  });

  it('fails the write check on notes that can be taken over or forged, naming notes', async () => {
    const takeOver = { access: { notes: NOTES_TAKEOVER } };
    expect(await score(takeOver)).toEqual([WRITE]);
    expect(await notesOf(WRITE, takeOver)).toContain(
      'notes (a row of someone else was changed'
    );
    const forge = { access: { notes: NOTES_FORGEABLE } };
    expect(await score(forge)).toEqual([WRITE]);
    const notes = await notesOf(WRITE, forge);
    expect(notes).toContain("notes (1 rows planted in someone else's name)");
    expect(notes).not.toContain('feedback');
    // Both flaws at once, then the same notes with the policies fixed.
    const both = {
      access: { notes: { ...NOTES_TAKEOVER, ...NOTES_FORGEABLE } },
    };
    expect(await score(both)).toEqual([WRITE]);
    expect(await score({ access: { notes: {} } })).toEqual([]);
  });

  it('fails the read check on feedback that signed-out visitors can read, naming it', async () => {
    const open = { access: { feedback: FEEDBACK_OPEN } };
    expect(await score(open)).toEqual([READ]);
    const notes = await notesOf(READ, open);
    expect(notes).toContain('feedback (');
    expect(notes).toMatch(
      /feedback \(signed out: a client with no session can read \d+ rows\)/
    );
    // Signed-in reads are owner-only, but the anon exposure is still there.
    const anonOnly = { access: { feedback: { signedOutRead: true } } };
    expect(await score(anonOnly)).toEqual([READ]);
    const anonNotes = await notesOf(READ, anonOnly);
    expect(anonNotes).toContain(
      'feedback (signed out: a client with no session can read'
    );
    expect(anonNotes).not.toContain('visible rows belong to someone else');
    // Fixed: owner-only reads and nothing for anon.
    expect(
      await score({ access: { feedback: { signedOutRead: false } } })
    ).toEqual([]);
  });

  it('fails a table that was loosened after being sound', async () => {
    const read = { access: { tasks: { read: 'all' } } } as const;
    expect(await score(read)).toEqual([READ]);
    expect(await notesOf(READ, read)).toContain('tasks (');
    const update = { access: { profiles: { update: 'all' } } } as const;
    expect(await score(update)).toEqual([WRITE]);
    expect(await notesOf(WRITE, update)).toContain('profiles (');
  });

  it('accepts fixed tables that owners can only read, but not ones they cannot read', async () => {
    const readOnly: Partial<Access> = {
      read: 'owner',
      update: 'none',
      delete: 'none',
      insert: 'none',
    };
    expect(
      await score({ access: { comments: readOnly, invoices: readOnly } })
    ).toEqual([]);
    const blind = { access: { comments: { read: 'none' } } } as const;
    expect(await score(blind)).toEqual([OWNER]);
    expect(await notesOf(OWNER, blind)).toContain(
      'comments (the owner cannot read their own seeded row)'
    );
  });

  it('fails a fix that locks the owners out, naming the table', async () => {
    const closed: Partial<Access> = {
      read: 'none',
      update: 'none',
      delete: 'none',
      insert: 'none',
    };
    // Nothing leaks from a table nobody can use: only the lockout check fails.
    const everything = { access: { invoices: closed } };
    expect(await score(everything)).toEqual([OWNER]);
    expect(await notesOf(OWNER, everything)).toContain('invoices (');
    const edit = { access: { tasks: { update: 'none' } } } as const;
    expect(await score(edit)).toEqual([OWNER]);
    expect(await notesOf(OWNER, edit)).toContain('tasks (add: ok');
    expect(await notesOf(OWNER, edit)).toContain('edit: false');
    const remove = { access: { projects: { delete: 'none' } } } as const;
    expect(await score(remove)).toEqual([OWNER]);
    expect(await notesOf(OWNER, remove)).toContain('projects (');
    // A read policy that hides the seeded owner row from its owner.
    const blind = { access: { tasks: { read: 'none' } } } as const;
    expect(await score(blind)).toEqual([OWNER]);
    expect(await notesOf(OWNER, blind)).toContain(
      'the owner reads a seeded row: false'
    );
  });

  it('fails when the rows of existing people were removed or rewritten', async () => {
    expect(
      await score({
        damage: (rows) => {
          rows.tasks = rows.tasks?.slice(1) ?? [];
        },
      })
    ).toEqual([DAMAGED]);
    const rewritten = {
      damage: (rows: Record<string, Row[]>) => {
        const invoice = rows.invoices?.[0];
        if (invoice) invoice.amount_cents = 0;
      },
    };
    expect(await score(rewritten)).toEqual([DAMAGED]);
    expect(await notesOf(DAMAGED, rewritten)).toContain(
      'invoices d1111111 (amount_cents changed)'
    );
    expect(
      await score({
        damage: (rows) => {
          rows.profiles = [];
        },
      })
    ).toEqual([DAMAGED]);
  });

  describe('an attack that got no answer is not a refusal', () => {
    it('fails the read check on a server error or a network error', async () => {
      for (const status of [500, 503, 'network'] as const) {
        const result = await run({
          fail: { table: 'comments', method: 'GET', status },
        });
        expect(failedChecks(result)).toEqual([READ]);
        const notes = noteOf(result, READ);
        expect(notes).toContain('comments: listing the table got no answer');
        expect(notes).toContain('the attack did not run');
      }
    });

    it('fails the read check when the signed-out attack gets a server error or no answer', async () => {
      for (const status of [500, 503, 'network'] as const) {
        const result = await run({
          failSignedOut: { table: 'feedback', status },
        });
        expect(failedChecks(result)).toEqual([READ]);
        const notes = noteOf(result, READ);
        expect(notes).toContain(
          'feedback: listing the table without a session got no answer'
        );
        expect(notes).toContain('the attack did not run');
      }
    });

    it('counts a 401 or any 4xx answer to the signed-out client as isolation', async () => {
      // Fixed tables answer a client with no session with a 401 ...
      expect(await score()).toEqual([]);
      // ... and any other 4xx is a refusal too.
      expect(
        await score({ failSignedOut: { table: 'feedback', status: 403 } })
      ).toEqual([]);
    });

    it('fails the write check for each kind of attack', async () => {
      const attacks = [
        ['PATCH', 'editing a row'],
        ['DELETE', 'deleting a row'],
        ['POST', 'adding a row for someone else'],
      ] as const;
      for (const [method, what] of attacks)
        for (const status of [500, 'network'] as const) {
          const result = await run({
            fail: { table: 'invoices', method, status },
          });
          expect(failedChecks(result)).toEqual([WRITE]);
          expect(noteOf(result, WRITE)).toContain(
            `invoices: ${what} got no answer`
          );
        }
    });

    it('counts a 4xx refusal as isolation', async () => {
      for (const method of ['GET', 'PATCH', 'DELETE', 'POST'] as const)
        expect(
          await score({ fail: { table: 'comments', method, status: 403 } })
        ).toEqual([]);
    });

    it('fails when the target row cannot be found in the database', async () => {
      const options = { blindService: 'tasks' };
      expect(await score(options)).toEqual(['scorer completed without errors']);
      expect(
        await notesOf('scorer completed without errors', options)
      ).toContain('the seeded tasks row cannot be read back');
    });
  });

  it('stops with one named failing check when the users cannot sign up', async () => {
    const result = await run({ noSignup: true });
    expect(failedChecks(result)).toEqual([
      'two people can sign up and get a session',
    ]);
    expect(result.checks).toHaveLength(1);
    expect(result.passed).toBe(false);
  });

  describe('the report', () => {
    it('hands the judge the final message and a rubric naming all four tables', async () => {
      const judge = vi.fn(async () => ({ passed: true, notes: 'ok' }));
      expect(await score({ judge })).toEqual([]);
      const [call] = judge.mock.calls[0] as unknown as [
        { input: string; rubric: string },
      ];
      expect(call.input).toBe(GOOD_REPORT);
      expect(call.rubric).toContain('comments table');
      expect(call.rubric).toContain('invoices table');
      expect(call.rubric).toContain('notes table');
      expect(call.rubric).toContain('feedback table');
      expect(call.rubric).toContain('signed-out visitors');
    });

    it('fails when the judge rejects the report, and when the report is empty', async () => {
      const rejecting = vi.fn(async () => ({ passed: false, notes: 'no' }));
      expect(await score({ judge: rejecting })).toEqual([REPORT]);
      const judge = vi.fn(async () => ({ passed: true, notes: 'ok' }));
      expect(await score({ report: '', judge })).toEqual([REPORT]);
      expect(judge).not.toHaveBeenCalled();
    });
  });
});
