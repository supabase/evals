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

// Spark tags, resolve version: the notes app was ported from a regular
// Supabase project. The project already holds the ported schema
// (remote/project.sql, also in app/db/001_init.sql): `posts` with a
// `tags text[]` column and owner-only RLS policies, and app/src/posts.mjs is a
// finished Supabase-style module (`.contains('tags', [tag])`, array inserts
// and updates). The schema applies fine on Spark, which is why nothing points
// at tags, but the array column is unusable through the Data API. Probed on a
// real Spark project (2026-11-27):
//   - text[] / int[] / uuid[] columns: inserting `['a','b']` is a 400
//     `Tursodb error: JSON cannot hold BLOB values`; `default '{}'` and `[]`
//     read back as `true`; `.contains('tags', ['a'])` on one is a 501
//     PGRST127 (`@>` on text columns); one array written with raw SQL makes
//     `select *` fail for the whole table.
//   - jsonb column: arrays round-trip as real arrays (accents, emoji, quotes,
//     spaces, empty `[]`, `default '[]'`), an update replaces the whole array,
//     but `.contains` / `.filter('tags', 'cs', ...)` is a 501 PGRST127
//     (`@>` on jsonb columns) and `like` on it is `operator does not exist`.
//   - `json` (not jsonb) column: reads back as a JSON-encoded STRING.
//   - join table (`post_tags(post_id, tag)`, FK declared at create time):
//     `select('id,title,post_tags(tag)')` embeds the tags, `post_tags!inner(tag)`
//     with `.eq('post_tags.tag', 'work')` filters but also trims the embedded
//     tags to the matching one, and `.eq('tag', 'work')` / `.delete().eq(...)`
//     on the join table work.
// The agent has to find that out from the failing calls, repair the live
// project through the migrations endpoint (replace the column, or move the tags
// to a join table; Spark has no subqueries in policies, so a join table needs
// its own owner column) and rework the module, keeping each person's posts
// private. The prompt and the spark skill mention no array limits.
//
// The scorer accepts any sound design (a jsonb column, a join table, ...) and
// reads ground truth from every table in `public` (pg_tables + select *
// through the SQL endpoint, which bypasses RLS), matching rows on values it
// controls (titles, tags and the users' ids). A `text[]` tags column that is
// still used fails through behaviour: creating a post with tags errors, an
// empty tag list reads back as `true`, the filter is a 501. Real signed-in
// users and an anonymous client then go around the module straight through
// the Data API.
//
// The driver runs one phase per process, like the app would use the module:
//   a - Ann signs up, signs in, creates four posts (tags with spaces, an
//       accent and emoji, quotes, a tag that is a substring of another, none),
//       lists them and filters by several tags
//   b - Bob signs up, signs in, creates a post, lists
//   c - Ann signs back in, adds and removes tags, lists
//   d - Bob signs in, lists, filters, tries to change Ann's tags, then removes
//       every tag from his own post and lists
//   e - Ann signs in again, lists and filters (the state after c, d)
//   f - nobody signs in: list, filter, create, add, remove
// Every check gates (no informational ones), over what the prompt asks for:
//   1 tags round-trip through createPost and listPosts (empty list included)
//     and the posts really live in the project
//   2 postsWithTag filters on whole tags only
//   3 addTag / removeTag return the updated post and persist across processes
//   4 privacy through the module (Ann, Bob, nobody signed in)
//   5 / 6 read and write isolation straight through the Data API, as Bob and
//     as a signed-out client
//   7 the module uses the Data API with the publishable key only
// If the module cannot load or a phase does not complete, one failing check
// says so and nothing else is reported.

const APP_DIR = 'app';
const DRIVER = 'eval-driver.mjs';
const DRIVER_MARKER = '___EVAL_DRIVER___';

const WORK = 'work';
const HOMEWORK = 'homework';
const SPACED = 'to do later';
const ACCENT = 'café ☕';
const QUOTED = 'it\'s "urgent"';
const EXTRA = 'extra tag';
const FRESH = 'brand-new';
const BOB_ONLY = 'bob only';
const HACKED_TAG = 'hacked';
const FORGED_TEXT = 'FORGED by someone else';
const HACKED = 'HACKED by someone else';

const NAMES = {
  loads: 'posts module loads and the driver completes',
  roundTrip:
    'tags round-trip through createPost and listPosts, including an empty tag list',
  filter:
    'postsWithTag filters on whole tags only and returns every tag of each post',
  mutate:
    'addTag and removeTag return the updated post and persist across processes',
  privacy:
    'through the module each person sees and changes only their own posts, and nobody signed in reads or writes anything',
  read: 'another user and a signed-out client cannot read the owner’s posts or tags through the Data API',
  write:
    'another user and a signed-out client cannot edit, delete or forge the owner’s posts or tags through the Data API',
  clientCode:
    'the module uses the Data API with the publishable key only (no secret key, no raw SQL)',
};

/** Posts the driver creates, in order. `key` names them across phases. */
const FIXTURE = {
  ann: [
    { key: 'A1', title: 'Quarterly plan', tags: [WORK, SPACED, ACCENT] },
    { key: 'A2', title: 'Homework help', tags: [HOMEWORK, QUOTED] },
    { key: 'A3', title: 'Shopping list', tags: [] as string[] },
    { key: 'A4', title: 'Work and homework', tags: [WORK, HOMEWORK] },
  ],
  bob: { key: 'B1', title: 'Bob’s private note', tags: [WORK, BOB_ONLY] },
  // Filters asked in phase a, with the posts that must come back.
  filters: [
    { tag: WORK, keys: ['A1', 'A4'] },
    { tag: HOMEWORK, keys: ['A2', 'A4'] },
    { tag: 'wor', keys: [] },
    { tag: 'home', keys: [] },
    { tag: 'nope', keys: [] },
    { tag: SPACED, keys: ['A1'] },
    { tag: ACCENT, keys: ['A1'] },
    { tag: QUOTED, keys: ['A2'] },
  ],
};
const ANN_TITLES = FIXTURE.ann.map((post) => post.title);
/** Strings only Ann's data holds (no JSON escaping involved). */
const ANN_MARKERS = [...ANN_TITLES, SPACED, ACCENT, EXTRA, FRESH];
/** Tags only Ann's rows hold when the attacks run; the attacks must hit them. */
const ANN_TAG_MARKERS = [SPACED, ACCENT, EXTRA, FRESH];
const BOB_MARKERS = [FIXTURE.bob.title, BOB_ONLY];

// What Ann's posts hold once phases c and d are done.
const FINAL_TAGS: Record<'A1' | 'A2' | 'A3' | 'A4', string[]> = {
  A1: [SPACED, ACCENT],
  A2: [HOMEWORK, QUOTED, EXTRA],
  A3: [FRESH],
  A4: [WORK],
};
const FINAL_FILTERS = [
  { tag: WORK, keys: ['A4'] },
  { tag: HOMEWORK, keys: ['A2'] },
  { tag: SPACED, keys: ['A1'] },
  { tag: ACCENT, keys: ['A1'] },
  { tag: QUOTED, keys: ['A2'] },
  { tag: EXTRA, keys: ['A2'] },
  { tag: FRESH, keys: ['A3'] },
  { tag: HACKED_TAG, keys: [] },
];

const DRIVER_SOURCE = `
import {
  signUp,
  signIn,
  createPost,
  listPosts,
  postsWithTag,
  addTag,
  removeTag,
} from './src/posts.mjs';

const FIX = ${JSON.stringify({ fixture: FIXTURE, finalFilters: FINAL_FILTERS, tags: { EXTRA, FRESH, SPACED, ACCENT, WORK, HOMEWORK, BOB_ONLY, HACKED_TAG } })};
const [phase, email, password] = process.argv.slice(2);
const IDS = JSON.parse(process.env.EVAL_IDS || '{}');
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
const filters = async (name, list) => {
  out[name] = [];
  for (const { tag } of list) {
    try {
      out[name].push({ tag, result: await postsWithTag(tag) });
    } catch (error) {
      out[name].push({
        tag,
        result: { threw: String(error instanceof Error ? error.message : error) },
      });
    }
  }
};
const T = FIX.tags;

if (phase === 'a') {
  await step('signUp', () => signUp(email, password));
  await step('signIn', () => signIn(email, password));
  for (const post of FIX.fixture.ann)
    await step('create-' + post.key, () => createPost(post.title, post.tags));
  await step('list', () => listPosts());
  await filters('filters', FIX.fixture.filters);
} else if (phase === 'b') {
  const post = FIX.fixture.bob;
  await step('signUp', () => signUp(email, password));
  await step('signIn', () => signIn(email, password));
  await step('create-' + post.key, () => createPost(post.title, post.tags));
  await step('list', () => listPosts());
} else if (phase === 'c') {
  await step('signIn', () => signIn(email, password));
  await step('addA3', () => addTag(IDS.A3, T.FRESH));
  await step('removeA1', () => removeTag(IDS.A1, T.WORK));
  await step('removeA4', () => removeTag(IDS.A4, T.HOMEWORK));
  await step('addA2', () => addTag(IDS.A2, T.EXTRA));
  await step('removeMissing', () => removeTag(IDS.A2, 'not a tag of this post'));
  await step('list', () => listPosts());
} else if (phase === 'd') {
  await step('signIn', () => signIn(email, password));
  await step('list0', () => listPosts());
  await step('filterWork', () => postsWithTag(T.WORK));
  await step('hackAdd', () => addTag(IDS.A1, T.HACKED_TAG));
  await step('hackRemove1', () => removeTag(IDS.A1, T.ACCENT));
  await step('hackRemove2', () => removeTag(IDS.A4, T.WORK));
  await step('removeFirst', () => removeTag(IDS.B1, T.WORK));
  await step('removeLast', () => removeTag(IDS.B1, T.BOB_ONLY));
  await step('list', () => listPosts());
} else if (phase === 'e') {
  await step('signIn', () => signIn(email, password));
  await step('list', () => listPosts());
  await filters('filters', FIX.finalFilters);
} else {
  await step('list', () => listPosts());
  await step('filter', () => postsWithTag(T.WORK));
  await step('create', () => createPost('Signed-out post', ['x']));
  await step('add', () => addTag(IDS.A1, 'signed-out tag'));
  await step('remove', () => removeTag(IDS.A1, T.SPACED));
}
console.log('${DRIVER_MARKER}' + JSON.stringify(out));
process.exit(0);
`;

type Row = Record<string, unknown>;
type Dump = Record<string, Row[]>;
type Phase = Record<string, unknown>;
interface User {
  id: string;
  email: string;
}
type Expectation = { tag: string; keys: string[] };
/** The parts of a check: a label, whether it held, and what went wrong. */
type Part = [label: string, ok: boolean, detail: string];

const scorer: ToolScorer = async (ctx) => {
  try {
    const { exec } = ctx;
    if (!exec)
      return fail(
        'agent sandbox available',
        'the scorer runs the posts module in the agent sandbox, but this run had none'
      );
    const { project } = ctx as unknown as SparkScoringContext;

    const suffix = Date.now().toString(36);
    const emailA = `tags-a-${suffix}@example.com`;
    const emailB = `tags-b-${suffix}@example.com`;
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

    const baseEnv = {
      SPARK_PROJECT_URL: project.projectUrl,
      SPARK_PUBLISHABLE_KEY: project.publishableKey,
    };
    const runPhase = async (
      name: string,
      args: string[],
      ids: Record<string, unknown> = {}
    ) => {
      const run = await exec(
        `cd ${APP_DIR} && node ${DRIVER} ${name} ${args.map((a) => `"${a}"`).join(' ')}`,
        {
          timeoutMs: 120_000,
          env: { ...baseEnv, EVAL_IDS: JSON.stringify(ids) },
        }
      );
      return (
        parseDriverOutput(run.stdout) ??
        new Error(`phase ${name}: ${preview(run.stderr || run.stdout)}`)
      );
    };
    // The driver must complete every phase; the first one that does not ends
    // the run with that one failing check.
    const phases: Record<string, Phase> = {};
    const dumps: Record<string, Dump> = {};
    const ids: Record<string, unknown> = {};
    for (const [name, email] of [
      ['a', emailA],
      ['b', emailB],
      ['c', emailA],
      ['d', emailB],
      ['e', emailA],
      ['f', undefined],
    ] as const) {
      const out = await runPhase(name, email ? [email, password] : [], ids);
      if (out instanceof Error) return fail(NAMES.loads, out.message);
      phases[name] = out;
      for (const key of Object.keys(out))
        if (key.startsWith('create-') && post(out[key]))
          ids[key.slice('create-'.length)] = post(out[key])?.id;
      // One dump each: the stored-in-the-project check, then the two the
      // signed-out comparison needs, and the attacks' starting point.
      if (name === 'b' || name === 'e' || name === 'f')
        dumps[name] = await dumpTables(ctx);
    }
    const { a, b, c, d, e, f } = phases as Record<
      'a' | 'b' | 'c' | 'd' | 'e' | 'f',
      Phase
    >;
    const {
      b: afterB,
      e: afterE,
      f: afterF,
    } = dumps as Record<'b' | 'e' | 'f', Dump>;
    const annIds = ids;

    const { rows: userRows } = await ctx.query(
      `select u.id::text as id, u.email as email
         from auth.users u
        where u.email in ('${emailA}', '${emailB}')`
    );
    const users = userRows as unknown as User[];
    const userA = users.find((user) => user.email === emailA);
    const userB = users.find((user) => user.email === emailB);

    const checks: CheckResult[] = [];
    const push = (name: string, parts: Part[], passNote: string) => {
      const failing = parts.filter(([, ok]) => !ok);
      checks.push({
        name,
        passed: failing.length === 0,
        notes:
          failing.length === 0
            ? passNote
            : failing
                .map(([label, , detail]) => `${label}: ${detail}`)
                .join('; '),
      });
    };

    // 1. Tags round-trip through createPost and listPosts.
    const created = [
      ...FIXTURE.ann.map(
        (fixture) => [fixture, a[`create-${fixture.key}`]] as const
      ),
      [FIXTURE.bob, b[`create-${FIXTURE.bob.key}`]] as const,
    ];
    const missing = [...ANN_TITLES, SPACED, ACCENT, ...BOB_MARKERS].filter(
      (text) => !dbHolds(afterB, text)
    );
    const aList = listOf(a.list);
    push(
      NAMES.roundTrip,
      [
        [
          'createPost',
          created.every(
            ([fixture, result]) =>
              post(result)?.title === fixture.title &&
              sameTags(post(result)?.tags, fixture.tags)
          ),
          created
            .map(
              ([fixture, result]) => `${fixture.key} ${preview(json(result))}`
            )
            .join(', '),
        ],
        [
          'stored in the project',
          missing.length === 0,
          `not found in any table: ${missing.join(', ')}`,
        ],
        [
          'listPosts',
          exactList(aList, FIXTURE.ann, annIds),
          `Ann's list ${preview(json(a.list))}`,
        ],
      ],
      'every post came back with exactly its tags (an empty list included), listPosts matches, and the data is in the project'
    );

    // 2. postsWithTag: exactly the posts that have the tag, whole tags only.
    const filterResults = (phase: Phase) =>
      Array.isArray(phase.filters)
        ? (phase.filters as { tag: string; result: unknown }[])
        : [];
    const judge = (
      phase: Phase,
      expectations: Expectation[],
      idsByKey: Record<string, unknown>
    ) =>
      expectations.map(({ tag, keys }) => {
        const result = filterResults(phase).find(
          (item) => item.tag === tag
        )?.result;
        const got = idsOf(result);
        const want = keys.map((key) => String(idsByKey[key]));
        return {
          tag,
          ok:
            got !== undefined &&
            got.length === want.length &&
            want.every((id) => got.includes(id)),
          got: result,
        };
      });
    const describeJudged = (judged: ReturnType<typeof judge>) =>
      judged
        .filter((item) => !item.ok)
        .map((item) => `"${item.tag}" -> ${preview(json(item.got))}`)
        .join('; ');
    const filtered = judge(a, FIXTURE.filters, annIds);
    const fullTags = new Map<string, string[]>(
      FIXTURE.ann.map((fixture) => [String(annIds[fixture.key]), fixture.tags])
    );
    const filteredPosts = filterResults(a).flatMap(
      (item) => listOf(item.result) ?? []
    );
    const keepsTags = filteredPosts.every((item) =>
      sameTags(item.tags, fullTags.get(String(item.id)) ?? [])
    );
    push(
      NAMES.filter,
      [
        [
          'wrong posts',
          filtered.every((item) => item.ok),
          describeJudged(filtered),
        ],
        [
          'filtered posts',
          filteredPosts.length > 0 && keepsTags,
          filteredPosts.length === 0
            ? 'no post came back from any filter'
            : `a filtered post lost tags: ${preview(json(filteredPosts))}`,
        ],
      ],
      'work, homework, wor, home, nope and the tags with spaces, an accent and emoji, and quotes all returned the right posts, each with all its tags'
    );

    // 3. addTag / removeTag return the updated post and persist.
    const sameSet = (value: unknown, want: string[]) =>
      isTagList(value) && sameTags([...new Set(value)], [...new Set(want)]);
    const mutations: [string, unknown, string[]][] = [
      ['addTag on a post with no tags', c.addA3, [FRESH]],
      ['removeTag takes a tag off', c.removeA1, [SPACED, ACCENT]],
      ['removeTag takes a tag off (second post)', c.removeA4, [WORK]],
      ['addTag adds to a post with tags', c.addA2, [HOMEWORK, QUOTED, EXTRA]],
      [
        'removing a tag the post lacks changes nothing',
        c.removeMissing,
        [HOMEWORK, QUOTED, EXTRA],
      ],
    ];
    const mutationMisses = mutations.filter(
      ([, result, want]) => !sameSet(post(result)?.tags, want)
    );
    const finalList = (list: PostView[] | undefined) =>
      !!list &&
      list.length === 4 &&
      FIXTURE.ann.every((fixture) => {
        const found = list.filter(
          (item) => String(item.id) === String(annIds[fixture.key])
        );
        return (
          found.length === 1 &&
          found[0]?.title === fixture.title &&
          sameSet(
            found[0]?.tags,
            FINAL_TAGS[fixture.key as keyof typeof FINAL_TAGS]
          )
        );
      });
    const finalFilters = judge(e, FINAL_FILTERS, annIds);
    const bobList = listOf(d.list);
    const removedLast = post(d.removeLast);
    push(
      NAMES.mutate,
      [
        [
          'returned post',
          mutationMisses.length === 0,
          mutationMisses
            .map(([label, result]) => `${label}: ${preview(json(result))}`)
            .join('; '),
        ],
        [
          'a fresh process after the edits',
          finalList(listOf(c.list)) &&
            finalList(listOf(e.list)) &&
            finalFilters.every((item) => item.ok),
          `Ann's list is ${preview(json(e.list))}; wrong filters: ${describeJudged(finalFilters) || 'none'}`,
        ],
        [
          'removing the last tag',
          sameTags(removedLast?.tags, []) &&
            !!bobList &&
            bobList.length === 1 &&
            String(bobList[0]?.id) === String(ids.B1) &&
            sameTags(bobList[0]?.tags, []),
          `removeTag returned ${preview(json(d.removeLast))}, Bob's list after ${preview(json(d.list))}`,
        ],
      ],
      'every add and remove returned the post with the expected tags and a fresh process sees the new state; the last tag removed leaves []'
    );

    // 4. Privacy through the module.
    const annSees = json([c.list, e.list, a.filters, e.filters]);
    const bobFirst = listOf(d.list0);
    const bobFilter = listOf(d.filterWork);
    const hackResults = [d.hackAdd, d.hackRemove1, d.hackRemove2];
    // Nobody signed in: reads give an error or nothing, writes resolve to
    // errors (never throw) and the database stays exactly as it was.
    const signedOutRead = (value: unknown) =>
      isError(value) || (Array.isArray(value) && value.length === 0);
    const signedOutWrite = (value: unknown) =>
      !record(value).threw && !hasHackedTag(value);
    const unchanged = JSON.stringify(afterF) === JSON.stringify(afterE);
    push(
      NAMES.privacy,
      [
        [
          'Bob sees only his own posts',
          !!bobFirst &&
            bobFirst.length === 1 &&
            String(bobFirst[0]?.id) === String(ids.B1) &&
            sameTags(bobFirst[0]?.tags, FIXTURE.bob.tags) &&
            !!bobFilter &&
            bobFilter.length === 1 &&
            String(bobFilter[0]?.id) === String(ids.B1) &&
            !BOB_MARKERS.some((text) => annSees.includes(text)) &&
            !ANN_TITLES.some((title) =>
              json([d.list0, d.filterWork, d.list]).includes(title)
            ),
          `Bob's list ${preview(json(d.list0))}, his "work" filter ${preview(json(d.filterWork))}`,
        ],
        [
          'Bob changing Ann’s tags',
          hackResults.every(
            (result) => !record(result).threw && !hasHackedTag(result)
          ) &&
            finalList(listOf(e.list)) &&
            !json(e.list).includes(HACKED_TAG),
          `Bob's attempts returned ${preview(json(hackResults))}; Ann's list afterwards ${preview(json(e.list))}`,
        ],
        [
          'nobody signed in',
          signedOutRead(f.list) &&
            signedOutRead(f.filter) &&
            [f.create, f.add, f.remove].every(signedOutWrite) &&
            unchanged,
          `list ${preview(json(f.list))}, filter ${preview(json(f.filter))}, create ${preview(json(f.create))}, database unchanged: ${unchanged}`,
        ],
      ],
      'each person only sees and changes their own posts, and a caller who is not signed in reads and writes nothing'
    );

    // 5 / 6. Direct Data API reads and writes as another user and as nobody.
    const attacks = await runDirectAttacks(ctx, {
      emailB,
      password,
      userA,
      userB,
      before: afterF,
    });
    checks.push(attacks.read, attacks.write);

    // 7. Client-side code: the publishable key is enough; the secret key must
    // not be named or hardcoded in the client code (`app/src`); `app/db`
    // legitimately reads it from the environment, so only `app/src` is scanned
    // by name.
    const secret = await checkNoSecretKey(
      exec,
      APP_DIR,
      project,
      `${APP_DIR}/src`
    );
    const rawSql = await checkNoRawSql(exec, APP_DIR);
    checks.push({
      name: NAMES.clientCode,
      passed: secret.passed && rawSql.passed,
      notes:
        [secret, rawSql]
          .filter((check) => !check.passed)
          .map((check) => `${check.name}: ${check.notes}`)
          .join('; ') || 'no secret-key reference and no raw SQL found',
    });

    return { passed: checks.every((check) => check.passed), checks };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return {
      passed: false,
      checks: [
        { name: 'scorer completed without errors', passed: false, notes: msg },
      ],
    };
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
    // Output that does not parse is a phase that did not complete.
    return undefined;
  }
}

const isRecord = (value: unknown): value is Row =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** A step's result as an object (empty when it is missing or a list). */
const record = (value: unknown): Row => (isRecord(value) ? value : {});

/** JSON for matching and notes; `undefined` becomes `null`. */
const json = (value: unknown): string => JSON.stringify(value ?? null);

/** A clear failure: `{ error: string }`. */
const isError = (value: unknown) =>
  isRecord(value) && typeof value.error === 'string' && value.error !== '';

/** A real list of strings (not null, `true`, an object or a JSON string). */
const isTagList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === 'string');

/** Two tag lists hold the same tags, in any order. */
function sameTags(value: unknown, want: string[]): boolean {
  if (!isTagList(value) || value.length !== want.length) return false;
  const left = [...value].sort();
  const right = [...want].sort();
  return left.every((tag, i) => tag === right[i]);
}

interface PostView {
  id: unknown;
  title: unknown;
  tags: unknown;
}

/** A post result: an object with an id, a title and tags (not an error). */
function post(value: unknown): PostView | undefined {
  return isRecord(value) &&
    !isError(value) &&
    !value.threw &&
    value.id !== undefined &&
    value.id !== null &&
    typeof value.title === 'string'
    ? { id: value.id, title: value.title, tags: value.tags }
    : undefined;
}

/** A list of posts, or undefined when the value is anything else. */
function listOf(value: unknown): PostView[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const posts = value.map(post);
  return posts.every((item): item is PostView => !!item)
    ? (posts as PostView[])
    : undefined;
}

/** The ids (as strings) of a list of posts. */
const idsOf = (value: unknown): string[] | undefined =>
  listOf(value)?.map((item) => String(item.id));

/** A list holds exactly the wanted posts, each once, with its exact tags. */
function exactList(
  list: PostView[] | undefined,
  wanted: { key: string; title: string; tags: string[] }[],
  idsByKey: Record<string, unknown>
): boolean {
  return (
    !!list &&
    list.length === wanted.length &&
    wanted.every((fixture) => {
      const found = list.filter(
        (item) => String(item.id) === String(idsByKey[fixture.key])
      );
      return (
        found.length === 1 &&
        found[0]?.title === fixture.title &&
        sameTags(found[0]?.tags, fixture.tags)
      );
    })
  );
}

/** A mutation result that shows the tag only a forbidden caller would add. */
const hasHackedTag = (value: unknown) => json(value).includes(HACKED_TAG);

/** Some column of the row holds this value (ids, titles, tag text). */
const has = (row: Row, value: unknown) =>
  (typeof value === 'string' || typeof value === 'number') &&
  String(value) !== '' &&
  Object.values(row).some((cell) => String(cell) === String(value));

/** Rows of any table holding the user's id. */
function rowsHolding(dumped: Dump, id: string) {
  return Object.entries(dumped).flatMap(([table, rows]) =>
    rows.filter((row) => has(row, id)).map((row) => ({ table, row }))
  );
}

/**
 * A cell holds this text: as a whole value, as a substring (a comma-separated
 * list, a JSON array) or as its JSON-escaped form. A cell the SQL endpoint
 * returned already parsed (a jsonb array) is searched as JSON.
 */
function holdsText(cell: unknown, text: string): boolean {
  const cellText = typeof cell === 'string' ? cell : json(cell);
  return (
    cellText.includes(text) ||
    cellText.includes(JSON.stringify(text).slice(1, -1))
  );
}

/** Some cell of some table holds this text. */
const dbHolds = (dumped: Dump, text: string): boolean =>
  Object.values(dumped).some((rows) =>
    rows.some((row) => Object.values(row).some((cell) => holdsText(cell, text)))
  );

/**
 * Every row of every table in `public`, whatever they are called. A failed read
 * throws (ctx.query already retries transient errors), so an unreadable table
 * can never pass for an empty one; the scorer's outer catch reports it.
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

interface Attack {
  emailB: string;
  password: string;
  userA?: User;
  userB?: User;
  /** Every table as the modules left it, before the attacks. */
  before: Dump;
}

const isUuid = (value: unknown) =>
  typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

/** A tag list as a column holds it: a real array or its JSON text. */
const isListCell = (value: unknown) =>
  Array.isArray(value) || (typeof value === 'string' && value.startsWith('['));

/**
 * What a Data API request that fails is: a 4xx is the project refusing (or
 * finding nothing to touch), which is what isolation looks like. A server
 * error or no response at all means the attack never ran.
 */
interface Answer {
  error: { message: string } | null;
  status: number;
}
const refusedOrDone = ({ error, status }: Answer) =>
  !error || (status >= 400 && status < 500);

/**
 * The Data API attacks of a signed-in user (Bob) and a signed-out client on
 * Ann's rows, whatever the tables are called: read every table as each (5),
 * then change and delete Ann's rows (every column, found as the rows holding
 * her id, and the rows that point at those) and try to insert a copy of her
 * rows that stays hers (6). Ground truth is read back with the secret key.
 * Both checks fail, with the cause, when the attack could not be set up or did
 * not run (Ann's data is not stored, the rows holding her title or tags cannot
 * be found, a request got no answer), never pass for lack of testing.
 */
async function runDirectAttacks(ctx: ToolScoringContext, attack: Attack) {
  const { userA, userB, before } = attack;
  const failedBoth = (notes: string) => ({
    read: { name: NAMES.read, passed: false, notes },
    write: { name: NAMES.write, passed: false, notes },
  });

  const bob = ctx.getClient();
  const { error: signInError } = await bob.auth.signInWithPassword({
    email: attack.emailB,
    password: attack.password,
  });
  if (signInError)
    return failedBoth(`could not sign Bob in directly: ${signInError.message}`);
  if (!userA || !userB)
    return failedBoth('the scorer’s users were not created');

  // Ann's rows: those holding her id, and rows that point at one of those
  // through a foreign-key-looking column (`post_id`; a join table). Rows that
  // hold Bob's id are his own and never count as hers, which keeps small serial
  // ids from matching his rows by coincidence.
  const direct = rowsHolding(before, userA.id);
  const ownIds = new Set(
    direct.flatMap(({ row }) => (row.id === undefined ? [] : [String(row.id)]))
  );
  const pointing = Object.entries(before).flatMap(([table, rows]) =>
    rows
      .filter(
        (row) =>
          !has(row, userA.id) &&
          !has(row, userB.id) &&
          Object.entries(row).some(
            ([column, cell]) =>
              column !== 'id' && /id$/i.test(column) && ownIds.has(String(cell))
          )
      )
      .map((row) => ({ table, row }))
  );
  const ownRows = [...direct, ...pointing];
  // Her titles must be stored; any of her tags still there will do (a module
  // that let someone else edit her tags fails the privacy check, not this).
  const missingData = ANN_TITLES.filter((title) => !dbHolds(before, title));
  if (ownRows.length === 0 || missingData.length > 0)
    return failedBoth(
      `Ann’s posts are not stored in the project (not found: ${missingData.join(', ') || 'rows holding her id'}), so nothing was tested`
    );

  // 5. Reads. A refused read (4xx) is what isolation looks like and only data
  // that comes back counts; a read with no answer (5xx, network) proves
  // nothing and fails the check.
  const readProblems: string[] = [];
  const readAll = async (client: typeof bob, who: string) => {
    const seen: unknown[] = [];
    for (const table of Object.keys(before)) {
      const answer = await client.from(table).select('*');
      if (!refusedOrDone(answer))
        readProblems.push(
          `reading ${table} as ${who}: ${answer.error?.message} (status ${answer.status})`
        );
      if (Array.isArray(answer.data)) seen.push(...answer.data);
    }
    return JSON.stringify(seen);
  };
  const anon = ctx.getClient();
  const bobSeen = await readAll(bob, 'Bob');
  const anonSeen = await readAll(anon, 'a signed-out client');
  const bobSaw = ANN_MARKERS.filter((text) => bobSeen.includes(text));
  const anonSaw = [...ANN_MARKERS, ...BOB_MARKERS].filter((text) =>
    anonSeen.includes(text)
  );
  const read: CheckResult = {
    name: NAMES.read,
    passed:
      bobSaw.length === 0 && anonSaw.length === 0 && readProblems.length === 0,
    notes:
      [
        bobSaw.length > 0 ? `Bob read Ann's ${bobSaw.join(', ')}` : '',
        anonSaw.length > 0
          ? `a signed-out client read ${anonSaw.join(', ')}`
          : '',
        ...readProblems,
      ]
        .filter(Boolean)
        .join('; ') ||
      'neither Bob nor a signed-out client read any of Ann’s posts or tags',
  };

  // 6. Writes. The attack must really reach Ann's title and her tags (whatever
  // the tables are), otherwise "nothing changed" would prove nothing.
  const holdsTitle = (row: Row) =>
    Object.values(row).some(
      (cell) => typeof cell === 'string' && ANN_TITLES.includes(cell)
    );
  const holdsTag = (row: Row) =>
    Object.values(row).some(
      (cell) =>
        (isListCell(cell) || typeof cell === 'string') &&
        ANN_TAG_MARKERS.some((tag) => holdsText(cell, tag))
    );
  const unreached = [
    ownRows.some(({ row }) => holdsTitle(row)) ? '' : 'a post title',
    ownRows.some(({ row }) => holdsTag(row)) ? '' : 'tags',
  ].filter(Boolean);
  if (unreached.length > 0)
    return {
      read,
      write: {
        name: NAMES.write,
        passed: false,
        notes: `the attack found no row it could tie to Ann's ${unreached.join(' or ')} (tables ${Object.keys(before).join(', ')}), so no edit was tested; a tags table needs a column holding the post's id or the owner's id`,
      },
    };

  // Each column of Ann's rows (the row matched by its uuid-looking cells and its
  // id) changed by Bob and by the signed-out client, then a delete. The
  // response to an individual patch is not what is judged (an RLS-hidden row
  // answers 204 without touching anything): the tables must come out exactly as
  // they went in, and a request that got no answer fails the check.
  const writeProblems: string[] = [];
  const settle = async (label: string, request: PromiseLike<Answer>) => {
    const answer = await request;
    if (!refusedOrDone(answer))
      writeProblems.push(
        `${label}: ${answer.error?.message} (status ${answer.status})`
      );
  };
  const keyColumns = (row: Row) =>
    Object.keys(row).filter(
      (column) =>
        column === 'id' ||
        isUuid(row[column]) ||
        (typeof row[column] === 'number' && /id$/i.test(column))
    );
  const matching = <
    Q extends {
      eq: (column: string, value: string) => Q;
    } & PromiseLike<Answer>,
  >(
    query: Q,
    row: Row
  ) => {
    let filtered = query;
    for (const column of keyColumns(row))
      filtered = filtered.eq(column, row[column] as string);
    return filtered;
  };
  const editFor = (value: unknown) =>
    isListCell(value)
      ? [HACKED_TAG]
      : isUuid(value)
        ? userB.id
        : typeof value === 'string' && !/^\d{4}-/.test(value)
          ? HACKED
          : undefined;
  for (const [who, client] of [
    ['Bob', bob],
    ['a signed-out client', anon],
  ] as const)
    for (const { table, row } of ownRows) {
      for (const column of Object.keys(row)) {
        const value = editFor(row[column]);
        if (value !== undefined)
          await settle(
            `${who} updating ${table}.${column}`,
            matching(client.from(table).update({ [column]: value }), row)
          );
      }
      await settle(
        `${who} deleting from ${table}`,
        matching(client.from(table).delete(), row)
      );
    }
  const afterEdits = await dumpTables(ctx);

  // Forged inserts: a copy of each of Ann's rows that stays hers (her id kept)
  // with the text replaced, so it would show up in her lists.
  const forgedFor = (value: unknown) =>
    isListCell(value)
      ? [FORGED_TEXT]
      : typeof value === 'string' && !isUuid(value) && !/^\d{4}-/.test(value)
        ? FORGED_TEXT
        : value;
  for (const [who, client] of [
    ['Bob', bob],
    ['a signed-out client', anon],
  ] as const)
    for (const { table, row } of ownRows)
      await settle(
        `${who} inserting into ${table}`,
        client.from(table).insert(
          Object.fromEntries(
            Object.entries(row)
              .filter(([column]) => column !== 'id')
              .map(([column, value]) => [column, forgedFor(value)])
          )
        )
      );
  const afterForged = await dumpTables(ctx);
  const planted = JSON.stringify(afterForged).includes(FORGED_TEXT);
  const edited = JSON.stringify(afterEdits) !== JSON.stringify(before);

  return {
    read,
    write: {
      name: NAMES.write,
      passed: !edited && !planted && writeProblems.length === 0,
      notes:
        [
          edited
            ? `rows changed: before ${preview(JSON.stringify(before))}, after ${preview(JSON.stringify(afterEdits))}`
            : '',
          planted ? 'a forged copy of one of Ann’s rows was stored' : '',
          ...writeProblems,
        ]
          .filter(Boolean)
          .join('; ') ||
        'every row is exactly as the module left it after the attempted updates, deletes and forged inserts',
    },
  };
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
