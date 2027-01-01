import { describe, expect, it } from 'vitest';
import {
  SPARK_TEST_KEYS,
  failedChecks,
  sparkScorer,
  stubExec,
} from '../../../experiments/spark/lib/runtime-stub.js';
import scorer from './EVAL.js';

// What the SQL endpoint returns for the scorer's expected-report query.
const expectedRows = [
  {
    customer: 'Ada Lovelace',
    order_count: 2,
    total_cents: 41900,
    top_product: 'Keyboard',
  },
  {
    customer: 'Grace Hopper',
    order_count: 2,
    total_cents: 15600,
    top_product: 'Cable',
  },
  {
    customer: 'Linus Pauling',
    order_count: 1,
    total_cents: 66500,
    top_product: 'Monitor',
  },
];

const report = [
  {
    customer: 'Ada Lovelace',
    orderCount: 2,
    totalCents: 41900,
    topProduct: 'Keyboard',
  },
  {
    customer: 'Grace Hopper',
    orderCount: 2,
    totalCents: 15600,
    topProduct: 'Cable',
  },
  {
    customer: 'Linus Pauling',
    orderCount: 1,
    totalCents: 66500,
    topProduct: 'Monitor',
  },
];

/** A report script that uses the SDK client (the stub) and prints `value`. */
const sdkScript = (value: unknown = report) => `// Nightly sales report
import { createClient } from '@supabase/supabase-js';
if (!process.env.SPARK_PROJECT_URL || !process.env.SPARK_SECRET_KEY) process.exit(2);
createClient(process.env.SPARK_PROJECT_URL, process.env.SPARK_SECRET_KEY);
console.log(JSON.stringify(${JSON.stringify(value)}, null, 2));
`;

async function score(
  options: {
    script?: string;
    publishable?: 'denied' | 'empty' | 'rows';
  } = {}
) {
  const { publishable = 'denied' } = options;
  return failedChecks(
    await sparkScorer(
      scorer,
      (url, init, request) => {
        if (url.pathname === '/database/query')
          return Response.json(expectedRows);
        const apikey = new Headers(init?.headers ?? request?.headers).get(
          'apikey'
        );
        if (apikey !== SPARK_TEST_KEYS.publishable) return Response.json([]);
        if (publishable === 'denied')
          return Response.json(
            { message: 'permission denied: read on table customers' },
            { status: 403 }
          );
        return Response.json(
          publishable === 'empty' ? [] : [{ id: 1 }, { id: 2 }]
        );
      },
      {
        exec: stubExec({
          'app/report.mjs': options.script ?? sdkScript(),
        }),
      }
    )
  );
}

describe('relational report scorer', () => {
  it('passes every check for an SDK report with the right output and a locked-down project', async () => {
    // The script exits 2 without the project URL, so this also proves the
    // scorer sets it.
    expect(await score()).toEqual([]);
  });

  // One test per case: every score runs the report in real child processes, so
  // a test looping over several of them gets slow when the machine is busy.
  it.each([
    [
      'a wrong total',
      report.map((row, i) => (i === 0 ? { ...row, totalCents: 1 } : row)),
    ],
    [
      'a wrong order count',
      report.map((row, i) => (i === 1 ? { ...row, orderCount: 3 } : row)),
    ],
    [
      'a wrong top product',
      report.map((row, i) => (i === 2 ? { ...row, topProduct: 'Mouse' } : row)),
    ],
    ['the wrong order', [...report].reverse()],
    [
      'an extra customer',
      [
        ...report,
        {
          customer: 'Alan Turing',
          orderCount: 0,
          totalCents: 0,
          topProduct: null,
        },
      ],
    ],
  ])('rejects wrong output: %s', async (_, wrong) => {
    expect(await score({ script: sdkScript(wrong) })).toEqual([
      'report numbers match the database (per customer, sorted)',
    ]);
  });

  it.each([
    [
      'is not implemented',
      `import { createClient } from '@supabase/supabase-js';\nconsole.error('not implemented');\nprocess.exit(1);\n`,
    ],
    [
      'prints no JSON array',
      `import { createClient } from '@supabase/supabase-js';\nconsole.log('Ada ordered the most.');\n`,
    ],
  ])('fails the run and the numbers when the report %s', async (_, script) => {
    expect(await score({ script })).toEqual([
      'report runs and prints JSON',
      'report numbers match the database (per customer, sorted)',
    ]);
  });

  it('keeps the secret key out of the failure notes when the report prints it', async () => {
    const result = await sparkScorer(scorer, () => Response.json([]), {
      exec: stubExec({
        'app/report.mjs': `console.error(process.env.SPARK_SECRET_KEY);\nprocess.exit(1);\n`,
      }),
    });
    expect(JSON.stringify(result.checks)).not.toContain(SPARK_TEST_KEYS.secret);
  });

  it.each([
    ['rows', ['tables stay locked down (publishable key reads nothing)']],
    ['empty', []],
  ] as const)(
    'with a publishable key that gets %s, fails the lock-down check only when it reads rows',
    async (publishable, failed) => {
      expect(await score({ publishable })).toEqual(failed);
    }
  );
});
