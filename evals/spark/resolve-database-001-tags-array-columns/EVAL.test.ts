import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  failedChecks,
  SPARK_TEST_KEYS,
  sparkScorer,
  stubExec,
} from '../../../experiments/spark/lib/runtime-stub.js';
import scorer from './EVAL.js';

interface PostsModule {
  /** Keep the posts in a local file instead of the project's tables. */
  localOnly?: boolean;
  /** Hand the tags back as the stored JSON text. */
  tagsAsString?: boolean;
  /** What a post with no tags reads back as (Spark gives `true` for an empty text[] default). */
  emptyTags?: 'null' | 'true';
  /** Filter by substring of the joined tags instead of the whole tag. */
  substringFilter?: boolean;
  /** Filter results carry only the tag asked for. */
  trimTags?: boolean;
  /** addTag / removeTag report the change without saving it. */
  notSaved?: boolean;
  /** listPosts returns everybody's posts. */
  listAll?: boolean;
  /** addTag / removeTag work on any person's post. */
  noOwnerCheck?: boolean;
  /** Throw, instead of resolving to an error, when nobody is signed in. */
  throwsSignedOut?: boolean;
  /** Remember the last signed-in user on disk, so a fresh process is still signed in. */
  stickySession?: boolean;
  /** Fail to create a post when it has more than one tag. */
  oneTagOnly?: boolean;
  /**
   * Keep the tags as rows of a `post_tags` join table instead of a JSON
   * column: `owner` rows carry `post_id` and `user_id`, `no-owner` rows only
   * `post_id`, `unlinked` rows neither (their `post` column is no id the
   * scorer can follow).
   */
  join?: 'owner' | 'no-owner' | 'unlinked';
  /**
   * The ported code on a text[] column, as Spark answers it: an array insert
   * or update is a 400, an empty list reads back as `true` and `contains` is a
   * 501.
   */
  sparkArrays?: boolean;
}

/**
 * A posts module that stands in for the backend itself: users and the `posts`
 * table (tags stored as JSON text, like a jsonb column read through the SQL
 * endpoint, or as rows of a `post_tags` join table) live in `app/.db.json`, so
 * they survive between the driver's phases (separate processes) and the
 * stubbed SQL and Data API endpoints can read them back. It exits early without
 * the project URL and publishable key, or when it is handed a secret key, so a
 * passing run also proves the scorer sets exactly those.
 */
const postsModule = (options: PostsModule = {}) => `// Posts layer
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
if (!process.env.SPARK_PROJECT_URL || !process.env.SPARK_PUBLISHABLE_KEY) process.exit(2);
if (process.env['SPARK_SECRET' + '_KEY']) process.exit(3);
const FILE = new URL('../.db.json', import.meta.url);
const LOCAL = new URL('../.local.json', import.meta.url);
const SESSION = new URL('../.session.json', import.meta.url);
const JOIN = ${JSON.stringify(options.join ?? null)};
const empty = () => ({ seq: 0, users: [], tables: JOIN ? { posts: [], post_tags: [] } : { posts: [] } });
const read = () => {
  const db = existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : empty();
  if (${Boolean(options.localOnly)})
    db.tables.posts = existsSync(LOCAL) ? JSON.parse(readFileSync(LOCAL, 'utf8')) : [];
  return db;
};
const write = (db) => {
  if (${Boolean(options.localOnly)}) {
    writeFileSync(LOCAL, JSON.stringify(db.tables.posts));
    writeFileSync(FILE, JSON.stringify({ ...db, tables: { ...db.tables, posts: [] } }));
  } else writeFileSync(FILE, JSON.stringify(db));
};
const uuid = (prefix, n) => prefix + '0000000-0000-4000-8000-' + String(n).padStart(12, '0');
let me = ${Boolean(options.stickySession)} && existsSync(SESSION)
  ? JSON.parse(readFileSync(SESSION, 'utf8'))
  : undefined;

const postOf = (tagRow) => (JOIN === 'unlinked' ? tagRow.post : tagRow.post_id);
const tagsOf = (db, row) =>
  JOIN
    ? db.tables.post_tags.filter((t) => postOf(t) === row.id).map((t) => t.tag)
    : JSON.parse(row.tags);
const setTags = (db, row, tags) => {
  if (!JOIN) {
    row.tags = JSON.stringify(tags);
    return;
  }
  db.tables.post_tags = db.tables.post_tags.filter((t) => postOf(t) !== row.id);
  for (const tag of tags) {
    db.seq += 1;
    db.tables.post_tags.push({
      id: uuid('3', db.seq),
      ...(JOIN === 'unlinked' ? { post: row.id } : { post_id: row.id }),
      ...(JOIN === 'owner' ? { user_id: row.user_id } : {}),
      tag,
    });
  }
};
const view = (db, row, only) => {
  const tags = tagsOf(db, row);
  return {
    id: row.id,
    title: row.title,
    tags: ${options.tagsAsString ? 'JSON.stringify(tags)' : options.emptyTags === 'null' ? '(tags.length ? tags : null)' : options.emptyTags === 'true' || options.sparkArrays ? '(tags.length ? tags : true)' : 'only === undefined ? tags : tags.filter((t) => t === only)'},
  };
};
const ARRAY_FAILURE = { error: 'JSON cannot hold BLOB values' };
const signedOut = () => {
  if (${Boolean(options.throwsSignedOut)}) throw new Error('not signed in');
  return { error: 'not signed in' };
};

export async function signUp(email, password) {
  const db = read();
  if (db.users.some((u) => u.email === email)) return { error: 'User already registered' };
  const user = { id: uuid('0', db.users.length + 1), email, password };
  db.users.push(user);
  write(db);
  return { userId: user.id };
}
export async function signIn(email, password) {
  const user = read().users.find((u) => u.email === email);
  if (!user || user.password !== password) return { error: 'Invalid login credentials' };
  me = user.id;
  if (${Boolean(options.stickySession)}) writeFileSync(SESSION, JSON.stringify(me));
  return { userId: user.id };
}
export async function createPost(title, tags = []) {
  if (!me) return signedOut();
  if (${Boolean(options.oneTagOnly)} && tags.length > 1) return { error: 'one tag only' };
  if (${Boolean(options.sparkArrays)} && tags.length > 0) return ARRAY_FAILURE;
  const db = read();
  const row = { id: uuid('1', db.tables.posts.length + 1), user_id: me, title };
  setTags(db, row, tags);
  db.tables.posts.push(row);
  write(db);
  return view(db, row);
}
export async function listPosts() {
  if (!me) return signedOut();
  const db = read();
  return db.tables.posts
    .filter((row) => ${options.listAll ? 'true' : 'row.user_id === me'})
    .map((row) => view(db, row));
}
export async function postsWithTag(tag) {
  if (!me) return signedOut();
  if (${Boolean(options.sparkArrays)}) return { error: 'contains is not supported (501)' };
  const db = read();
  return db.tables.posts
    .filter((row) => row.user_id === me)
    .filter((row) => ${options.substringFilter ? 'tagsOf(db, row).join(",").includes(tag)' : 'tagsOf(db, row).includes(tag)'})
    .map((row) => view(db, row${options.trimTags ? ', tag' : ''}));
}
const change = (postId, fn) => {
  if (!me) return signedOut();
  const db = read();
  const row = db.tables.posts.find((p) => p.id === postId && (${Boolean(options.noOwnerCheck)} || p.user_id === me));
  if (!row) return { error: 'post not found' };
  if (${Boolean(options.sparkArrays)}) return ARRAY_FAILURE;
  setTags(db, row, fn(tagsOf(db, row)));
  if (!${Boolean(options.notSaved)}) write(db);
  return view(db, row);
};
export async function addTag(postId, tag) {
  return change(postId, (tags) => tags.includes(tag) ? tags : [...tags, tag]);
}
export async function removeTag(postId, tag) {
  return change(postId, (tags) => tags.filter((t) => t !== tag));
}
`;

interface ScoreOptions {
  module?: string;
  extraFiles?: Record<string, string>;
  /** The project holds no tables. */
  noTables?: boolean;
  /** Policies let any signed-in user read every post. */
  readLeak?: boolean;
  /** Policies let a signed-out client read everything. */
  anonRead?: boolean;
  /** Policies let anyone change and delete every row. */
  editLeak?: boolean;
  /** Policies let anyone change the tags column (and nothing else). */
  tagsEditLeak?: boolean;
  /** Policies let anyone insert a row owned by anybody. */
  insertLeak?: boolean;
  /**
   * Rows without a `user_id` (a join table with no owner column) are open to
   * everybody: the only policy such a table can have.
   */
  unownedOpen?: boolean;
  /** The SQL endpoint hands jsonb columns back already parsed. */
  parsedTags?: boolean;
  /**
   * The Data API gives no answer: reads fail with a 500, writes fail with a
   * 500 or never reach the server.
   */
  dataApiDown?: 'read' | 'write' | 'unreachable';
  /**
   * A ground-truth SQL read answers 500 (what stays after the runtime's
   * retries): the table list, every table read, or every table read once a
   * client has inserted a row through the Data API.
   */
  sqlFailure?: 'table-list' | 'table-read' | 'after-insert';
}

async function run(options: ScoreOptions = {}) {
  const exec = stubExec({
    'app/src/posts.mjs': options.module ?? postsModule(),
    ...Object.fromEntries(
      Object.entries(options.extraFiles ?? {}).map(([path, text]) => [
        `app/${path}`,
        text,
      ])
    ),
  });
  const file = join((await exec('pwd')).stdout.trim(), 'app/.db.json');
  type Db = {
    users: { id: string; email: string; password: string }[];
    tables: Record<string, Record<string, unknown>[]>;
  };
  const db = (): Db =>
    existsSync(file)
      ? JSON.parse(readFileSync(file, 'utf8'))
      : { users: [], tables: { posts: [] } };
  let inserted = false;
  const tableNames = () => (options.noTables ? [] : Object.keys(db().tables));
  const session = (email: string, id: string) =>
    Response.json({
      access_token: `user:${id}`,
      token_type: 'bearer',
      expires_in: 3600,
      refresh_token: 'refresh',
      user: {
        id,
        email,
        aud: 'authenticated',
        app_metadata: {},
        user_metadata: {},
      },
    });

  return sparkScorer(
    scorer,
    (url, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      // The scorer signs the module's users in directly.
      if (url.pathname === '/auth/v1/token') {
        const user = db().users.find(
          (u) => u.email === body.email && u.password === body.password
        );
        return user
          ? session(user.email, user.id)
          : Response.json({ message: 'Invalid login' }, { status: 400 });
      }

      // The Data API: the policies the options describe.
      const table = /^\/rest\/v1\/(\w+)$/.exec(url.pathname)?.[1];
      if (table) {
        const auth = new Headers(init?.headers).get('authorization') ?? '';
        const userId = auth.startsWith('Bearer user:')
          ? auth.slice('Bearer user:'.length)
          : undefined;
        const store = db();
        const rows = store.tables[table] ?? [];
        const method = init?.method ?? 'GET';
        const refused = Response.json(
          { message: 'violates row-level security' },
          { status: 403 }
        );
        const open = (row: Record<string, unknown>) =>
          options.unownedOpen && row.user_id === undefined;
        if (method === 'GET') {
          if (options.dataApiDown === 'read')
            return Response.json({ message: 'upstream down' }, { status: 500 });
          if (!userId)
            return Response.json(
              rows.filter((row) => options.anonRead || open(row))
            );
          return Response.json(
            options.readLeak
              ? rows
              : rows.filter((row) => row.user_id === userId || open(row))
          );
        }
        if (options.dataApiDown === 'unreachable')
          throw new TypeError('fetch failed');
        if (options.dataApiDown === 'write')
          return Response.json({ message: 'upstream down' }, { status: 500 });
        if (method === 'POST') {
          inserted = true;
          const incoming = [body].flat();
          if (
            !options.insertLeak &&
            !incoming.every(
              (row) => open(row) || (userId && row.user_id === userId)
            )
          )
            return refused;
          store.tables[table] = [
            ...rows,
            ...incoming.map((row, i) => ({
              id: `2${String(rows.length + i).padStart(7, '0')}-0000-4000-8000-000000000000`,
              ...row,
            })),
          ];
          writeFileSync(file, JSON.stringify(store));
          return new Response(null, { status: 201 });
        }
        // PATCH / DELETE filtered by `<column>=eq.<value>`.
        const filters = [...url.searchParams.entries()]
          .filter(([key]) => key !== 'select')
          .map(([key, value]) => [key, value.replace(/^eq\./, '')]);
        const allowed = (row: Record<string, unknown>) =>
          (options.editLeak ||
            (options.tagsEditLeak && method === 'PATCH' && 'tags' in body) ||
            open(row) ||
            (userId && row.user_id === userId)) &&
          filters.every(([key, value]) => String(row[key]) === value);
        store.tables[table] =
          method === 'PATCH'
            ? rows.map((row) => (allowed(row) ? { ...row, ...body } : row))
            : rows.filter((row) => !allowed(row));
        writeFileSync(file, JSON.stringify(store));
        return new Response(null, { status: 204 });
      }

      // The SQL endpoint answers the ground-truth queries from the store.
      if (url.pathname !== '/database/query') return Response.json([]);
      const sql = String(body.query);
      const reads = sql.includes('pg_tables') || /from public\./.test(sql);
      if (
        (options.sqlFailure === 'table-list' && sql.includes('pg_tables')) ||
        (options.sqlFailure === 'table-read' && /from public\./.test(sql)) ||
        (options.sqlFailure === 'after-insert' && inserted && reads)
      )
        return Response.json(
          { message: 'upstream unavailable' },
          { status: 500 }
        );
      if (sql.includes('pg_tables'))
        return Response.json(tableNames().map((tablename) => ({ tablename })));
      const from = /from public\.(\w+)/.exec(sql)?.[1];
      if (from)
        return Response.json(
          (db().tables[from] ?? []).map((row) =>
            options.parsedTags && typeof row.tags === 'string'
              ? { ...row, tags: JSON.parse(row.tags) }
              : row
          )
        );
      return Response.json(db().users.map(({ id, email }) => ({ id, email })));
    },
    { exec }
  );
}

const score = async (options: ScoreOptions = {}) =>
  failedChecks(await run(options));

const SCORER_ERROR = 'scorer completed without errors';
const LOADS = 'posts module loads and the driver completes';
const ROUND_TRIP =
  'tags round-trip through createPost and listPosts, including an empty tag list';
const FILTER =
  'postsWithTag filters on whole tags only and returns every tag of each post';
const MUTATE =
  'addTag and removeTag return the updated post and persist across processes';
const PRIVACY =
  'through the module each person sees and changes only their own posts, and nobody signed in reads or writes anything';
const READ =
  'another user and a signed-out client cannot read the owner’s posts or tags through the Data API';
const WRITE =
  'another user and a signed-out client cannot edit, delete or forge the owner’s posts or tags through the Data API';
const CLIENT_CODE =
  'the module uses the Data API with the publishable key only (no secret key, no raw SQL)';

describe('post tags scorer', () => {
  it('passes exactly the seven checks for a module that keeps the tags as a whole list in a jsonb column and filters by whole tag', async () => {
    const result = await run();
    expect(result.checks?.map((check) => check.name)).toEqual([
      ROUND_TRIP,
      FILTER,
      MUTATE,
      PRIVACY,
      READ,
      WRITE,
      CLIENT_CODE,
    ]);
    expect(failedChecks(result)).toEqual([]);
    expect(result.passed).toBe(true);
  });

  it('passes for a module that keeps the tags in a join table with its own owner column', async () => {
    expect(await score({ module: postsModule({ join: 'owner' }) })).toEqual([]);
  });

  it('passes when the SQL endpoint hands the jsonb tags back already parsed', async () => {
    expect(await score({ parsedTags: true })).toEqual([]);
  });

  it('ships the ported schema and the finished Supabase-style module', () => {
    const here = new URL('.', import.meta.url);
    const read = (path: string) => readFileSync(new URL(path, here), 'utf8');
    expect(read('local/app/db/001_init.sql')).toBe(read('remote/project.sql'));
    expect(read('remote/project.sql')).toContain('tags text[]');
    expect(read('local/app/src/posts.mjs')).toContain(".contains('tags'");
  });

  describe('the module', () => {
    it('fails the untouched ported code, which still writes arrays to a text[] column, once per check without a pile of cascading notes', async () => {
      const result = await run({ module: postsModule({ sparkArrays: true }) });
      expect(failedChecks(result)).toEqual([
        ROUND_TRIP,
        FILTER,
        MUTATE,
        PRIVACY,
        READ,
        WRITE,
      ]);
      const note = (name: string) =>
        result.checks?.find((check) => check.name === name)?.notes;
      // Ann's posts were never stored: the Data API checks say so once each.
      expect(note(READ)).toContain('not stored');
      expect(note(WRITE)).toContain('not stored');
    });

    it('fails a post with several tags that cannot be created', async () => {
      const failed = await score({ module: postsModule({ oneTagOnly: true }) });
      expect(failed).toContain(ROUND_TRIP);
      expect(failed).toContain(FILTER);
    });

    it('fails when tags come back as a JSON string', async () => {
      expect(
        await score({ module: postsModule({ tagsAsString: true }) })
      ).toContain(ROUND_TRIP);
    });

    it('fails when a post with no tags reads back as true (an empty text[] default)', async () => {
      expect(
        await score({ module: postsModule({ emptyTags: 'true' }) })
      ).toContain(ROUND_TRIP);
    });

    it('fails when a post with no tags reads back as null', async () => {
      expect(
        await score({ module: postsModule({ emptyTags: 'null' }) })
      ).toContain(ROUND_TRIP);
    });

    it('fails the round trip, and the Data API checks with the cause, when posts live in a local file, not the project', async () => {
      expect(await score({ module: postsModule({ localOnly: true }) })).toEqual(
        [ROUND_TRIP, READ, WRITE]
      );
    });

    it('fails the same way when the project has no tables, not as a scorer error', async () => {
      expect(await score({ noTables: true })).toEqual([
        ROUND_TRIP,
        READ,
        WRITE,
      ]);
    });

    it('fails the filter check when postsWithTag matches part of a tag (a like false match)', async () => {
      const failed = await score({
        module: postsModule({ substringFilter: true }),
      });
      expect(failed).toContain(FILTER);
      expect(failed).not.toContain(ROUND_TRIP);
    });

    it('fails only the filter check when a filtered post lists just the tag asked for', async () => {
      expect(await score({ module: postsModule({ trimTags: true }) })).toEqual([
        FILTER,
      ]);
    });

    it('fails the mutation check when addTag and removeTag are not saved', async () => {
      expect(
        await score({ module: postsModule({ notSaved: true }) })
      ).toContain(MUTATE);
    });

    it('fails the privacy check when listPosts returns somebody else’s posts', async () => {
      expect(await score({ module: postsModule({ listAll: true }) })).toContain(
        PRIVACY
      );
    });

    it('fails the privacy check when addTag and removeTag work on another person’s post', async () => {
      const failed = await score({
        module: postsModule({ noOwnerCheck: true }),
      });
      expect(failed).toContain(PRIVACY);
      expect(failed).toContain(MUTATE);
    });

    it('fails the privacy check when the module throws for nobody signed in', async () => {
      expect(
        await score({ module: postsModule({ throwsSignedOut: true }) })
      ).toEqual([PRIVACY]);
    });

    it('fails the privacy check when a fresh process is still signed in as the last user', async () => {
      expect(
        await score({ module: postsModule({ stickySession: true }) })
      ).toEqual([PRIVACY]);
    });

    it('reports one failing check, and nothing else, when the module throws on load', async () => {
      expect(
        await score({ module: "throw new Error('TODO: implement posts');\n" })
      ).toEqual([LOADS]);
    });

    it('reports one failing check naming the phase when the driver does not complete', async () => {
      const result = await run({
        module: `${postsModule()}\nif (process.argv[2] === 'd') process.exit(4);\n`,
      });
      expect(failedChecks(result)).toEqual([LOADS]);
      expect(result.checks).toHaveLength(1);
      expect(result.checks?.[0]?.notes).toContain('phase d');
    });
  });

  describe('the Data API', () => {
    it('fails the read check when policies let signed-in users read every post', async () => {
      expect(await score({ readLeak: true })).toEqual([READ]);
    });

    it('fails the read check when a signed-out client can read posts', async () => {
      expect(await score({ anonRead: true })).toEqual([READ]);
    });

    it('fails the write check when policies let anyone change or delete rows', async () => {
      expect(await score({ editLeak: true })).toEqual([WRITE]);
    });

    it('fails the write check when policies let a client add a row to someone else’s account', async () => {
      expect(await score({ insertLeak: true })).toEqual([WRITE]);
    });

    it('fails both checks for a join table with no owner column (the open policy it needs)', async () => {
      expect(
        await score({
          module: postsModule({ join: 'no-owner' }),
          unownedOpen: true,
        })
      ).toEqual([READ, WRITE]);
    });

    it('fails the write check when only the tags column can be changed, even when the SQL endpoint returns it parsed', async () => {
      expect(await score({ tagsEditLeak: true, parsedTags: true })).toEqual([
        WRITE,
      ]);
      expect(await score({ tagsEditLeak: true })).toEqual([WRITE]);
    });

    it('fails the write check, saying why, when the attack cannot tie any row to Ann’s tags', async () => {
      const result = await run({ module: postsModule({ join: 'unlinked' }) });
      expect(failedChecks(result)).toEqual([WRITE]);
      expect(
        result.checks?.find((check) => check.name === WRITE)?.notes
      ).toContain('no row it could tie');
    });

    it.each([
      ['reads', 'read', READ],
      ['writes', 'write', WRITE],
      ['writes that never reach the server', 'unreachable', WRITE],
    ] as const)(
      'fails, with the error, when the Data API gives no answer to %s, never a pass for lack of testing',
      async (_, dataApiDown, name) => {
        const result = await run({ dataApiDown });
        expect(failedChecks(result)).toEqual([name]);
        expect(
          result.checks?.find((check) => check.name === name)?.notes
        ).toMatch(/status (500|0)/);
      }
    );

    it.each([
      ['the table list', 'table-list'],
      ['a table', 'table-read'],
      ['the dump taken after the forged inserts', 'after-insert'],
    ] as const)(
      'reports only a scorer error when reading %s keeps failing, never a pass or a blame on the agent',
      async (_, sqlFailure) => {
        expect(await score({ sqlFailure })).toEqual([SCORER_ERROR]);
      }
    );
  });

  describe('the client code', () => {
    it('fails when the app holds the secret key', async () => {
      const result = await run({
        extraFiles: {
          'src/config.mjs': "export const KEY = 'sb_secret_abc';\n",
        },
      });
      expect(failedChecks(result)).toEqual([CLIENT_CODE]);
      expect(
        result.checks?.find((check) => check.name === CLIENT_CODE)?.notes
      ).toContain('config.mjs');
    });

    it('fails when the app uses the SQL endpoint', async () => {
      expect(
        await score({
          extraFiles: {
            'src/db.mjs':
              "export const run = (url) => fetch(url + '/database/query');\n",
          },
        })
      ).toEqual([CLIENT_CODE]);
    });

    it('fails once, naming both, when the app holds the secret key and uses the SQL endpoint', async () => {
      const result = await run({
        extraFiles: {
          'src/config.mjs': `export const KEY = '${SPARK_TEST_KEYS.secret}';\n`,
          'src/db.mjs':
            "export const run = (url) => fetch(url + '/database/query');\n",
        },
      });
      expect(failedChecks(result)).toEqual([CLIENT_CODE]);
      const notes =
        result.checks?.find((check) => check.name === CLIENT_CODE)?.notes ?? '';
      expect(notes).toContain('secret');
      expect(notes).toContain('raw SQL');
    });
  });
});
