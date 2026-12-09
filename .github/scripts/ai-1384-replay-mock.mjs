import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const endpoint = 'https://braintrust.invalid';
const experiments = new Map();
const runIds = new Set();

globalThis.fetch = async (input, init) => {
  const url = new URL(input.url ?? input);
  assert.equal(url.origin, endpoint);
  const json = (body) => Response.json(body);
  switch (url.pathname) {
    case '/api/apikey/login':
      return json({
        org_info: [{ id: randomUUID(), name: 'replay', api_url: endpoint }],
      });
    case '/api/experiment/register': {
      const body = JSON.parse(init.body);
      const id = randomUUID();
      runIds.add(body.metadata.run_id);
      experiments.set(id, { name: body.metadata.experiment, roots: new Set() });
      return json({
        project: { id: body.project_id, name: 'replay' },
        experiment: {
          id,
          name: body.experiment_name,
          created: new Date().toISOString(),
        },
      });
    }
    case '/version':
      return json({});
    case '/logs3': {
      const body = JSON.parse(init.body);
      for (const event of body.rows) {
        if (event.span_attributes?.type === 'eval') {
          experiments.get(event.experiment_id).roots.add(event.span_id);
        }
      }
      return json({});
    }
    default:
      throw new Error('Unexpected Braintrust endpoint ' + url.pathname);
  }
};

process.on('exit', (code) => {
  if (code !== 0) return;
  const counts = [...experiments.values()].map(({ name, roots }) => [
    name,
    roots.size,
  ]);
  const total = counts.reduce((sum, [, count]) => sum + count, 0);
  assert.equal(runIds.size, 1);
  assert.equal(counts.length, 6);
  assert.equal(total, 516);
  assert.equal(
    counts.find(([name]) => name === 'codex-gpt-6-luna-cli-stable')?.[1],
    90
  );
  console.log(JSON.stringify(Object.fromEntries(counts)));
  console.log(
    `Verified ${total} eval rows, ${counts.length} experiments, and one run ID.`
  );
});
