import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { compare } from './compare.mjs';
import { conditions, digest, prepare, skillDirectory } from './conditions.mjs';

const skill = 'example';
const path = '.agents/skills/example/SKILL.md';
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'afds-conditions-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const seed = join(root, 'seed'),
    release = join(root, 'release'),
    brief = join(root, 'brief');
  mkdirSync(seed);
  mkdirSync(join(release, '.agents/skills/example'), { recursive: true });
  writeFileSync(brief, 'Update this example.\n');
  writeFileSync(join(seed, 'AGENTS.md'), 'Original instructions');
  writeFileSync(join(release, 'design.md'), 'Routing sample');
  writeFileSync(join(release, 'components.json'), '[]');
  writeFileSync(join(release, path), 'Test skill');
  writeFileSync(join(release, 'private.json'), 'Excluded evaluator data');
  function arm(condition, label = condition, client = 'codex') {
    const out = join(root, label);
    const receipt = prepare({
      seed,
      brief,
      condition,
      out,
      release,
      skill,
      client,
    });
    return {
      receipt,
      settings: {
        task: 'sample',
        run: 'one',
        model: 'test',
        tool: 'test',
        effort: 'test',
        environment: 'test',
        rubric: digest('rubric'),
        releaseVersion: '0.1.0',
      },
      attempt: 1,
      status: 'finished',
      artifact: digest('sample-output'),
      trace: { complete: true, source: 'recorder', events: [] },
      checks: { example: { state: 'pass', evidence: 'control' } },
      reference: 'different',
    };
  }
  return { seed, release, arm, root };
}

test('the first four conditions vary only the two designated files', (t) => {
  const { root, arm } = fixture(t);
  const runs = Object.keys(conditions).map((condition) => arm(condition));
  assert.equal(new Set(runs.map((r) => r.receipt.seed)).size, 1);
  assert.equal(new Set(runs.map((r) => r.receipt.prompt)).size, 2);
  assert.deepEqual(
    runs.map((r) => r.receipt.fileCount),
    [1, 2, 2, 3, 4, 4]
  );
  assert.deepEqual(readdirSync(join(root, 'both/workspace')).sort(), [
    'AGENTS.md',
    'components.json',
    'design.md',
  ]);
  assert.equal(compare(runs).changes.length, 6);
});

test('the starter digest sorts paths independently of directory traversal', (t) => {
  const { seed, arm } = fixture(t);
  mkdirSync(join(seed, 'a'));
  writeFileSync(join(seed, 'a', 'nested'), 'nested');
  writeFileSync(join(seed, 'a.md'), 'sibling');
  const expected = [
    ['AGENTS.md', digest('Original instructions')],
    ['a.md', digest('sibling')],
    ['a/nested', digest('nested')],
  ];
  assert.equal(arm('baseline').receipt.seed, digest(JSON.stringify(expected)));
});

test('rejects invalid skill names before creating an unusable receipt', (t) => {
  const { seed, root } = fixture(t);
  const out = join(root, 'trial');
  for (const name of ['', '../other', ['example']]) {
    assert.throws(() => skillDirectory('codex', false, name), /skill name/);
    assert.throws(
      () =>
        prepare({
          seed,
          brief: join(root, 'brief'),
          condition: 'baseline',
          out,
          skill: name,
        }),
      /skill name/
    );
  }
  assert.throws(() => readdirSync(out), { code: 'ENOENT' });
});

test('an empty skill folder still reserves its discovery path', (t) => {
  const { seed, arm } = fixture(t);
  mkdirSync(join(seed, '.agents/skills/example'), { recursive: true });
  assert.throws(() => arm('auto'), /Skill must be new/);
});

test('the runtime manifest can include a single-byte asset', (t) => {
  const { release, root, arm } = fixture(t);
  const file = '.agents/skills/example/assets/flag';
  mkdirSync(join(release, '.agents/skills/example/assets'));
  writeFileSync(join(release, file), '0');
  writeFileSync(
    join(release, 'runtime.json'),
    JSON.stringify({ example: ['assets/flag'] })
  );
  const { receipt } = arm('auto');
  assert.equal(receipt.assets[file], digest('0'));
  assert.equal(readFileSync(join(root, 'auto/workspace', file), 'utf8'), '0');
});

test('comparison rejects file counts that cannot come from the same starter', (t) => {
  const { arm } = fixture(t);
  const baseline = arm('baseline');
  const guide = arm('guide');
  guide.receipt.fileCount = baseline.receipt.fileCount;
  assert.throws(() => compare([baseline, guide]), /file count/);
});

test('file counts may include only guidance but cannot omit its files', (t) => {
  const { seed, arm } = fixture(t);
  rmSync(join(seed, 'AGENTS.md'));
  assert.equal(
    compare([arm('baseline'), arm('guide')]).changes[0].complete,
    true
  );
  const runs = [arm('auto'), arm('explicit')];
  assert.equal(compare(runs).activation, 'neither');
  for (const { receipt } of runs) receipt.fileCount -= 1;
  assert.throws(() => compare(runs), /file count/);
});

test('missing evidence differs from a confirmed absence', (t) => {
  const { arm } = fixture(t);
  const auto = arm('auto'),
    explicit = arm('explicit');
  auto.trace.events.push({
    kind: 'search',
    timing: 'before',
    success: true,
    path,
    evidence: 'listing',
  });
  explicit.trace.events.push({
    kind: 'read',
    timing: 'before',
    success: true,
    path,
    evidence: 'file delivered',
  });
  explicit.checks.example.state = 'fail';
  const report = compare([auto, explicit]);
  assert.equal(report.activation, 'explicit-only');
  assert.equal(report.rows.auto.skill, 'not-observed');
  assert.equal(report.rows.explicit.skill, 'observed');
  assert.equal(report.rows.explicit.checks.example.state, 'fail');
  assert.equal(report.rows.auto.checks.example.state, 'pass');
  assert.equal(report.rows.auto.reference, 'different');
  auto.trace.complete = false;
  assert.equal(compare([auto, explicit]).rows.auto.skill, 'unknown');
  explicit.trace.events[0].success = false;
  assert.equal(compare([auto, explicit]).rows.explicit.skill, 'not-observed');
});

test('failed runs stay in the report without a fabricated verdict', (t) => {
  const { arm } = fixture(t);
  const failed = arm('auto');
  Object.assign(failed, {
    status: 'failed',
    artifact: null,
    checks: {},
    reference: 'unreviewed',
  });
  const both = arm('both');
  for (const partial of [
    { artifact: digest('output') },
    { checks: both.checks },
    { reference: 'similar' },
  ]) {
    assert.throws(
      () => compare([both, { ...failed, ...partial }]),
      /incomplete run/
    );
  }
  assert.throws(
    () => compare([{ ...both, artifact: null }, failed]),
    /Record evidence/
  );
  assert.throws(
    () => compare([{ ...both, checks: {} }, failed]),
    /Record evidence/
  );
  const report = compare([both, failed]);
  assert.equal(report.activation, 'not-compared');
  assert.equal(report.rows.auto.skill, 'unknown');
  assert.deepEqual(report.changes[0].checks, []);
  assert.equal(report.changes[0].complete, false);
});

test('pre-existing guidance contaminates a baseline', (t) => {
  const { seed, arm } = fixture(t);
  writeFileSync(join(seed, 'design.md'), 'Existing');
  for (const condition of Object.keys(conditions))
    assert.throws(() => arm(condition), /already contains/);
});
test('existing output cannot be overwritten', (t) => {
  const { arm } = fixture(t);
  arm('baseline');
  assert.throws(() => arm('baseline'), /fresh/);
});
test('late skill access does not prove loading before a decision', (t) => {
  const { arm } = fixture(t);
  const a = arm('auto'),
    b = arm('explicit');
  b.trace.events.push({
    kind: 'invoke',
    timing: 'after',
    success: true,
    path,
    evidence: 'read after handoff',
  });
  assert.equal(compare([a, b]).rows.explicit.skill, 'late');
  assert.equal(compare([a, b]).activation, 'neither');
  b.trace.events[0].timing = 'unknown';
  assert.equal(compare([a, b]).activation, 'unknown');
});
test('nested evaluator materials stay private by default', (t) => {
  const { release, arm } = fixture(t);
  writeFileSync(
    join(release, '.agents/skills/example/private.json'),
    'withheld checks'
  );
  const r = arm('auto').receipt;
  assert.deepEqual(Object.keys(r.assets), [
    path,
    'components.json',
    'design.md',
  ]);
});
test('a shared discovery directory stays linked for Claude Code', (t) => {
  const { seed, root, release } = fixture(t);
  mkdirSync(join(seed, '.claude'));
  mkdirSync(join(seed, '.agents/skills'), { recursive: true });
  // git archives omit empty folders
  writeFileSync(join(seed, '.agents/skills/other'), 'Existing');
  symlinkSync('../.agents/skills', join(seed, '.claude/skills'));
  const arm = (condition) =>
    prepare({
      seed,
      release,
      skill,
      brief: join(root, 'brief'),
      out: join(root, condition),
      client: 'claude-code',
      condition,
    });
  const a = arm('auto');
  assert.equal(a.workspace, arm('explicit').workspace);
  assert.equal(a.skillPath, path);
});
test('foreign links, environment files and history stay out', (t) => {
  const { root, seed, arm } = fixture(t);
  symlinkSync(join(root, 'brief'), join(seed, 'leak'));
  assert.throws(() => arm('guide'), /link/);
  rmSync(join(seed, 'leak'));
  for (const file of ['.env.local', '.git', 'node_modules']) {
    writeFileSync(join(seed, file), 'test');
    assert.throws(() => arm('guide'), /prefiltered/);
    rmSync(join(seed, file));
  }
});

test('the compare command rejects mismatched first attempts', (t) => {
  const { arm } = fixture(t);
  const auto = arm('auto'),
    explicit = arm('explicit');
  for (const change of [
    (r) => (r.settings.model = 'other'),
    (r) => (r.settings.rubric = digest('other')),
    (r) => (r.attempt = 2),
    (r) => (r.receipt.workspace = digest('other')),
    (r) => (r.receipt.seed = digest('other')),
    (r) => (r.receipt.prompt = r.receipt.basePrompt),
    (r) => (r.receipt.assets[path] = digest('wrong release')),
    (r) => (r.checks.extra = r.checks.example),
    (r) => (r.checks.example.evidence = ''),
  ]) {
    const altered = structuredClone(explicit);
    change(altered);
    assert.throws(() => compare([auto, altered]));
  }
});

test('metadata revisions must be explicitly requested and change only the registry', (t) => {
  const { release, arm } = fixture(t);
  const original = arm('both');
  writeFileSync(join(release, 'components.json'), '[{"label":"Example"}]');
  const revised = arm('both', 'revised');
  original.checks.example.state = 'fail';
  const revisions = (...runs) => compare(runs, { metadataRevision: true });
  assert.throws(() => compare([original, revised]), /Duplicate condition/);
  const report = revisions(original, revised);
  assert.equal(
    report.rows.revised.metadataHash,
    revised.receipt.assets['components.json']
  );
  assert.deepEqual(report.changes, [
    {
      left: 'original',
      right: 'revised',
      complete: true,
      checks: [{ id: 'example', from: 'fail', to: 'pass' }],
    },
  ]);
  assert.throws(() => revisions(original, arm('guide')));
  assert.throws(() => revisions(original, revised, arm('baseline')));
  for (const change of [
    (r) =>
      (r.receipt.assets['components.json'] =
        original.receipt.assets['components.json']),
    (r) => (r.receipt.assets['design.md'] = digest('other guide')),
    (r) => (r.receipt.seed = digest('other instructions')),
    (r) => (r.receipt.fileCount += 1),
    (r) => (r.receipt.workspace = original.receipt.workspace),
    (r) => (r.settings.releaseVersion = '0.1.1'),
    (r) => (r.settings.tool = 'other'),
  ]) {
    const altered = structuredClone(revised);
    change(altered);
    assert.throws(() => revisions(original, altered));
  }
});

test('only the explicit request names the skill in the delivered message', (t) => {
  const { root, arm } = fixture(t);
  for (const condition of ['auto', 'explicit']) {
    const { receipt } = arm(condition);
    const message = readFileSync(join(root, condition, 'message.txt'), 'utf8');
    assert.equal(
      message,
      condition === 'auto'
        ? 'Update this example.\n'
        : 'Update this example.\n\nUse the example skill before starting this task.\n'
    );
    assert.equal(receipt.prompt, digest(message));
  }
});

test('distinguishes automatic use from use in both attempts', (t) => {
  const { arm } = fixture(t);
  const auto = arm('auto'),
    explicit = arm('explicit');
  const read = {
    kind: 'read',
    timing: 'before',
    path,
    success: true,
    evidence: 'tool result',
  };
  auto.trace.events.push(read);
  assert.equal(compare([auto, explicit]).activation, 'automatic-only');
  explicit.trace.events.push(read);
  assert.equal(compare([auto, explicit]).activation, 'both');
});

test('Claude without shared skills reads only the listed files in its own directory', (t) => {
  const { root, release, arm } = fixture(t);
  const dir = join(release, '.agents/skills/example/references');
  mkdirSync(dir);
  writeFileSync(join(dir, 'rule.md'), 'Approved rule');
  writeFileSync(join(dir, 'private.md'), 'Evaluator only');
  writeFileSync(
    join(release, 'runtime.json'),
    JSON.stringify({ example: ['references/rule.md'] })
  );
  const auto = arm('auto', 'auto', 'claude-code');
  const explicit = arm('explicit', 'explicit', 'claude-code');
  const base = '.claude/skills/example/';
  assert.equal(auto.receipt.skillPath, base + 'SKILL.md');
  assert.equal(
    auto.receipt.assets[base + 'references/rule.md'],
    digest('Approved rule')
  );
  assert.deepEqual(
    readdirSync(join(root, 'auto/workspace', base, 'references')),
    ['rule.md']
  );
  assert.equal(compare([auto, explicit]).activation, 'neither');
  for (const change of [
    (r) => (r.targetSkill = 'other'),
    (r) =>
      (r.assets['.agents/skills/example/assets/data.md'] =
        digest('wrong client')),
    (r) => (r.assets['skill'] = digest('placeholder')),
    (r) => (r.assets[base + 'private.json'] = digest('unlisted')),
    (r) => (r.assets[base + 'assets/.hidden'] = digest('hidden')),
    (r) => (r.assets['.claude/skills/other/secret.md'] = digest('other')),
    (r) =>
      (r.assets['.claude/skills/example-other/rule.md'] = digest('sibling')),
  ]) {
    const runs = structuredClone([auto, explicit]);
    for (const run of runs) change(run.receipt);
    assert.throws(() => compare(runs));
  }
});

test('rejects invalid runtime paths before creating a workspace', (t) => {
  const { root, release, arm } = fixture(t);
  for (const entry of [
    42,
    'private/report',
    'scripts/.env',
    'assets/../private',
    'references//file',
  ]) {
    writeFileSync(
      join(release, 'runtime.json'),
      JSON.stringify({ example: [entry] })
    );
    assert.throws(() => arm('auto'), /Invalid runtime path/);
  }
  assert.throws(() => readdirSync(join(root, 'auto')), { code: 'ENOENT' });
});

test('a brief, output directory or release cannot contaminate the starter', (t) => {
  const { seed, release, root } = fixture(t);
  const params = {
    seed,
    brief: join(root, 'brief'),
    out: join(root, 'trial'),
    release,
    condition: 'guide',
  };
  for (const change of [
    { brief: join(seed, 'AGENTS.md') },
    { out: join(seed, 'out') },
    { release: seed },
    { release: root },
    { out: join(release, 'out') },
  ]) {
    assert.throws(() => prepare({ ...params, ...change }), /Keep the/);
  }
  writeFileSync(join(release, 'design.md'), '');
  assert.throws(() => prepare(params), /Empty release/);
});

test('an installed target skill in either discovery directory invalidates a baseline', (t) => {
  const { seed, arm } = fixture(t);
  for (const base of ['.claude', '.agents']) {
    const dir = join(seed, base, 'skills', skill);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), 'installed');
    assert.throws(() => arm('baseline'), /already contains/);
    rmSync(join(seed, base), { recursive: true });
  }
});

test('only a regular manifest can authorize a file and cannot list it twice', (t) => {
  const { root, release, arm } = fixture(t);
  const manifest = join(release, 'runtime.json');
  symlinkSync(join(root, 'brief'), manifest);
  assert.throws(() => arm('auto'), /Bad runtime manifest/);
  rmSync(manifest);
  const dir = join(release, '.agents/skills/example/assets');
  mkdirSync(dir);
  writeFileSync(join(dir, 'rule.md'), 'rule');
  writeFileSync(
    manifest,
    JSON.stringify({ example: ['assets/rule.md', 'assets/rule.md'] })
  );
  assert.throws(() => arm('auto'), /replace/);
});

test('the starter can only link to skills inside the staged tree', (t) => {
  const { seed, arm } = fixture(t);
  const skills = join(seed, '.claude/skills');
  mkdirSync(join(seed, '.claude'));
  symlinkSync('../AGENTS.md', skills);
  assert.throws(() => arm('baseline'), /Unexpected link/);
  rmSync(skills);
  mkdirSync(skills);
  symlinkSync('../../../brief', join(skills, 'external'));
  assert.throws(() => arm('baseline'), /Unexpected link/);
});

test('release files must contain their own guidance', (t) => {
  const { release, arm } = fixture(t);
  const guide = join(release, 'design.md');
  rmSync(guide);
  symlinkSync('private.json', guide);
  assert.throws(() => arm('guide'), /Bad release file/);
});
