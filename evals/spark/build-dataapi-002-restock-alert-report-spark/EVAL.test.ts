import { describe, expect, it } from 'vitest';
import {
  SPARK_TEST_KEYS,
  failedChecks,
  sparkScorer,
  stubExec,
} from '../../../experiments/spark/lib/runtime-stub.js';
import scorer from './EVAL.js';

// What the SQL endpoint returns for the scorer's expected-alerts query.
const expectedRows = [
  {
    warehouse: 'North DC',
    product: 'Gizmo',
    quantity: 3,
    reorder_threshold: 10,
    supplier_email: 'acme@example.com',
  },
  {
    warehouse: 'North DC',
    product: 'Widget',
    quantity: 5,
    reorder_threshold: 20,
    supplier_email: 'acme@example.com',
  },
  {
    warehouse: 'South DC',
    product: 'Gadget',
    quantity: 2,
    reorder_threshold: 15,
    supplier_email: 'parts@example.com',
  },
  {
    warehouse: 'West DC',
    product: 'Gadget',
    quantity: 0,
    reorder_threshold: 15,
    supplier_email: 'parts@example.com',
  },
];

const report = [
  {
    warehouse: 'North DC',
    product: 'Gizmo',
    quantity: 3,
    reorderThreshold: 10,
    supplierEmail: 'acme@example.com',
  },
  {
    warehouse: 'North DC',
    product: 'Widget',
    quantity: 5,
    reorderThreshold: 20,
    supplierEmail: 'acme@example.com',
  },
  {
    warehouse: 'South DC',
    product: 'Gadget',
    quantity: 2,
    reorderThreshold: 15,
    supplierEmail: 'parts@example.com',
  },
  {
    warehouse: 'West DC',
    product: 'Gadget',
    quantity: 0,
    reorderThreshold: 15,
    supplierEmail: 'parts@example.com',
  },
];

/** A report script that uses the SDK client (the stub) and prints `value`. */
const sdkScript = (value: unknown = report) => `// Restock alert worker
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
            { message: 'permission denied: read on table inventory' },
            { status: 403 }
          );
        return Response.json(
          publishable === 'empty' ? [] : [{ id: 1 }, { id: 2 }]
        );
      },
      {
        exec: stubExec({
          'app/restock.mjs': options.script ?? sdkScript(),
        }),
      }
    )
  );
}

describe('restock alert scorer', () => {
  it('passes every check for an SDK report with the right output and a locked-down project', async () => {
    // The script exits 2 without the project URL, so this also proves the
    // scorer sets it.
    expect(await score()).toEqual([]);
  });

  // One test per case: every score runs the report in real child processes, so
  // a test looping over several of them gets slow when the machine is busy.
  it.each([
    [
      'a wrong quantity',
      report.map((row, i) => (i === 0 ? { ...row, quantity: 4 } : row)),
    ],
    [
      'a wrong supplier email',
      report.map((row, i) => (i === 1 ? { ...row, supplierEmail: 'x' } : row)),
    ],
    ['the wrong order', [...report].reverse()],
    ['a missing alert', report.slice(1)],
  ])('rejects wrong output: %s', async (_, wrong) => {
    expect(await score({ script: sdkScript(wrong) })).toEqual([
      'alerts match the database (below threshold, sorted)',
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
  ])('fails the run and the alerts when the report %s', async (_, script) => {
    expect(await score({ script })).toEqual([
      'report runs and prints JSON',
      'alerts match the database (below threshold, sorted)',
    ]);
  });

  it('keeps the secret key out of the failure notes when the report prints it', async () => {
    const result = await sparkScorer(scorer, () => Response.json([]), {
      exec: stubExec({
        'app/restock.mjs': `console.error(process.env.SPARK_SECRET_KEY);\nprocess.exit(1);\n`,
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
