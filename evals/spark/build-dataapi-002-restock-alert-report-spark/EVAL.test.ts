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
    // The script exits 2 without the project URL and secret key, so this also
    // proves the scorer sets them.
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
    [
      // West DC's Widget sits exactly at its threshold: not strictly below.
      'a product exactly at its threshold',
      [
        ...report,
        {
          warehouse: 'West DC',
          product: 'Widget',
          quantity: 20,
          reorderThreshold: 20,
          supplierEmail: 'acme@example.com',
        },
      ],
    ],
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

  it.each([
    ['rows', ['tables stay locked down (publishable key reads nothing)']],
    ['denied', []],
    ['empty', []],
  ] as const)(
    'with a publishable key that gets %s, fails the lock-down check only when it reads rows',
    async (publishable, failed) => {
      expect(await score({ publishable })).toEqual(failed);
    }
  );

  const printing = `console.log(JSON.stringify(${JSON.stringify(report)}));`;
  it.each([
    // Plain fetch against the REST API.
    [
      'uses plain fetch',
      `const res = await fetch(process.env.SPARK_PROJECT_URL + '/rest/v1/inventory');\n${printing}\n`,
    ],
    // Commented out, or a different package with the same prefix.
    [
      'has the import commented out',
      `// import { createClient } from '@supabase/supabase-js';\n${printing}\n`,
    ],
    [
      'imports a package with the same prefix',
      `import { createClient } from '@supabase/supabase-js-not-real';\n${printing}\n`,
    ],
  ])(
    'requires a real @supabase/supabase-js import when the report %s',
    async (_, script) => {
      expect(await score({ script })).toContain(
        'implementation uses @supabase/supabase-js'
      );
    }
  );

  it('accepts a dynamic @supabase/supabase-js import', async () => {
    expect(
      await score({
        script: `const { createClient } = await import('@supabase/supabase-js');\n${printing}\n`,
      })
    ).not.toContain('implementation uses @supabase/supabase-js');
  });

  it.each([
    `const driver = 'pg';`,
    `const driver = "postgres";`,
    `const command = 'psql -c "select 1"';`,
    `const path = '/database/query';`,
  ])(
    'rejects psql, raw Postgres drivers and the SQL endpoint: %s',
    async (extra) => {
      expect(await score({ script: `${sdkScript()}${extra}\n` })).toEqual([
        'report queries via the Data API, not raw SQL',
      ]);
    }
  );
});
