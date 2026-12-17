import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import {
  conditions,
  assertRuntimePath,
  skillDirectory,
} from './conditions.mjs';

const text = z.string().trim().min(1);
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const result = z.strictObject({
  state: z.enum(['pass', 'fail', 'review', 'exempt']),
  evidence: text,
});
const record = z.strictObject({
  receipt: z.strictObject({
    condition: z.enum(Object.keys(conditions)),
    basePrompt: hash,
    prompt: hash,
    seed: hash,
    client: z.enum(['codex', 'claude-code']),
    sharedSkills: z.boolean(),
    targetSkill: text.nullable(),
    workspace: hash,
    fileCount: z.number().int().nonnegative(),
    skillPath: text.nullable(),
    assets: z.record(text, hash),
  }),
  settings: z.strictObject({
    task: text,
    run: text,
    model: text,
    tool: text,
    effort: text,
    environment: text,
    rubric: hash,
    releaseVersion: text.optional(),
  }),
  status: z.enum(['finished', 'missing', 'failed']),
  attempt: z.literal(1),
  artifact: hash.nullable(),
  trace: z.strictObject({
    complete: z.boolean(),
    source: text.nullable(),
    events: z.array(
      z.strictObject({
        kind: z.enum(['read', 'invoke', 'search']),
        timing: z.enum(['before', 'after', 'unknown']),
        path: text,
        success: z.boolean(),
        evidence: text,
      })
    ),
  }),
  checks: z.record(text, result),
  reference: z.enum(['similar', 'different', 'unreviewed']),
});

// a search result or an agent's own claim cannot prove a read
function access(run, path) {
  if (!path) return 'absent';
  if (run.status !== 'finished' || !run.trace.source) return 'unknown';
  const delivered = run.trace.events.filter(
    (e) => e.success && e.kind !== 'search' && e.path === path
  );
  if (delivered.some((e) => e.timing === 'before')) return 'observed';
  if (!run.trace.complete || delivered.some((e) => e.timing === 'unknown'))
    return 'unknown';
  return delivered.length ? 'late' : 'not-observed';
}

function assets(r) {
  const kinds = conditions[r.condition];
  const directory = kinds.includes('skill')
    ? skillDirectory(r.client, r.sharedSkills, r.targetSkill)
    : null;
  assert.equal(
    r.skillPath,
    directory ? directory + '/SKILL.md' : null,
    'Wrong skill path'
  );
  if (r.skillPath)
    assert(r.assets[r.skillPath], 'Skill entry point is missing');
  for (const name of ['design.md', 'components.json']) {
    assert.equal(
      Object.hasOwn(r.assets, name),
      kinds.includes(name),
      'Unexpected guide or metadata'
    );
  }
  for (const key of Object.keys(r.assets)) {
    if (key === 'design.md' || key === 'components.json' || key === r.skillPath)
      continue;
    assert(directory && key.startsWith(directory + '/'), 'Unexpected addition');
    assertRuntimePath(key.slice(directory.length + 1));
  }
  assert.equal(
    r.prompt === r.basePrompt,
    r.condition !== 'explicit',
    'Prompt changed outside the explicit arm'
  );
}

function summarize(run) {
  const r = run.receipt;
  assets(r);
  if (run.status !== 'finished') {
    assert(
      !run.artifact &&
        !Object.keys(run.checks).length &&
        run.reference === 'unreviewed',
      'Do not score an incomplete run'
    );
  } else {
    assert(
      run.artifact && Object.keys(run.checks).length,
      'Record evidence or mark the run missing'
    );
  }
  return {
    status: run.status,
    guide: access(run, r.assets['design.md'] ? 'design.md' : null),
    metadata: access(
      run,
      r.assets['components.json'] ? 'components.json' : null
    ),
    skill: access(run, r.skillPath),
    checks: run.checks,
    reference: run.reference,
  };
}

function checkWorkspaceInputs(runs, metadataRevision) {
  const common = new Map();
  const starterFiles =
    runs[0].receipt.fileCount - Object.keys(runs[0].receipt.assets).length;
  assert(starterFiles >= 0, 'Invalid workspace file count');
  for (const { receipt: r } of runs) {
    assert.equal(
      r.fileCount,
      starterFiles + Object.keys(r.assets).length,
      'Unmatched starter file counts'
    );
    for (const [file, value] of Object.entries(r.assets)) {
      if (metadataRevision && file === 'components.json') continue;
      if (common.has(file))
        assert.equal(value, common.get(file), 'Guidance differs between arms');
      common.set(file, value);
    }
  }
}

function checkRevisions(runs) {
  assert.equal(runs.length, 2, 'Supply one pair of metadata revisions');
  const [original, revised] = runs.map((r) => r.receipt);
  assert(
    runs.every((r) => r.receipt.condition === 'both'),
    'Each revision needs the guide and metadata'
  );
  assert.notEqual(original.workspace, revised.workspace, 'Unchanged workspace');
  assert.notEqual(
    original.assets['components.json'],
    revised.assets['components.json'],
    'Unchanged metadata'
  );
}

function activation({ auto, explicit }) {
  if (!auto || !explicit) return 'not-compared';
  if ([auto.skill, explicit.skill].includes('unknown')) return 'unknown';
  if (auto.skill === 'observed')
    return explicit.skill === 'observed' ? 'both' : 'automatic-only';
  return explicit.skill === 'observed' ? 'explicit-only' : 'neither';
}

function compareChecks(rows, pairs) {
  const changes = [];
  for (const [left, right] of pairs) {
    if (!rows[left] || !rows[right]) continue;
    const complete = [left, right].every((k) => rows[k].status === 'finished');
    const checks = complete
      ? Object.keys(rows[left].checks)
          .sort()
          .map((id) => ({
            id,
            from: rows[left].checks[id].state,
            to: rows[right].checks[id].state,
          }))
      : [];
    changes.push({ left, right, complete, checks });
  }
  assert(changes.length, 'Include at least one matched comparison');
  return changes;
}

export function compare(input, { metadataRevision = false } = {}) {
  const runs = z.array(record).min(2).parse(input);
  const versions = ['original', 'revised'];
  if (metadataRevision) checkRevisions(runs);
  const receipts = new Map();
  const first = runs[0];
  const rows = {};
  let checkIds;
  for (const [index, run] of runs.entries()) {
    const r = run.receipt;
    const key = metadataRevision ? versions[index] : r.condition;
    assert.deepEqual(
      run.settings,
      first.settings,
      'Unmatched task, trial, model, tool, effort, environment or rubric'
    );
    assert.equal(
      r.targetSkill,
      first.receipt.targetSkill,
      'Different target skills'
    );
    assert.equal(
      r.sharedSkills,
      first.receipt.sharedSkills,
      'Different discovery roots'
    );
    assert.equal(r.client, first.receipt.client, 'Different client');
    assert.equal(r.seed, first.receipt.seed, 'Different starter');
    assert.equal(
      r.basePrompt,
      first.receipt.basePrompt,
      'Different base prompt'
    );
    assert(!receipts.has(key), 'Duplicate condition');
    receipts.set(key, r);
    if (run.status === 'finished') {
      const ids = Object.keys(run.checks).sort();
      assert.deepEqual(ids, checkIds ?? ids, 'Missing rubric criteria');
      checkIds = ids;
    }
    rows[key] = summarize(run);
    if (metadataRevision) rows[key].metadataHash = r.assets['components.json'];
  }
  checkWorkspaceInputs(runs, metadataRevision);
  if (receipts.has('explicit')) {
    const auto = receipts.get('auto');
    const explicit = receipts.get('explicit');
    assert(auto, 'An explicit request requires a matched automatic run');
    assert.equal(
      auto.workspace,
      explicit.workspace,
      'Activation test requires identical files'
    );
    assert.deepEqual(auto.assets, explicit.assets, 'Skill package changed');
  }
  const pairs = metadataRevision
    ? [versions]
    : [
        ['baseline', 'guide'],
        ['baseline', 'metadata'],
        ['guide', 'both'],
        ['metadata', 'both'],
        ['both', 'auto'],
        ['auto', 'explicit'],
      ];
  const changes = compareChecks(rows, pairs);
  return {
    settings: first.settings,
    rows,
    changes,
    activation: activation(rows),
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const args = process.argv.slice(2);
  const metadataRevision = args[0] === '--metadata-revision';
  if (metadataRevision) args.shift();
  assert(
    args.length === 1,
    'Expected [--metadata-revision] <reviewed-attempts.json>'
  );
  console.log(
    JSON.stringify(
      compare(JSON.parse(readFileSync(args[0], 'utf8')), { metadataRevision }),
      null,
      2
    )
  );
}
