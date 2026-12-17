import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const conditions = {
  baseline: [],
  guide: ['design.md'],
  metadata: ['components.json'],
  both: ['design.md', 'components.json'],
  auto: ['design.md', 'components.json', 'skill'],
  explicit: ['design.md', 'components.json', 'skill'],
};

export const digest = (data) => createHash('sha256').update(data).digest('hex');
const fingerprint = (files) =>
  digest(
    JSON.stringify([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
  );
const inside = (root, path) => !relative(root, path).split('/').includes('..');

function assertClean(path) {
  assert(
    !path
      .split('/')
      .some(
        (s) => s === '.git' || s === 'node_modules' || s.startsWith('.env')
      ),
    'Use a prefiltered snapshot'
  );
}

// relative paths let us compare two workspaces in different directories
function inventory(root) {
  const files = new Map();
  function visit(base) {
    for (const entry of readdirSync(join(root, base), {
      withFileTypes: true,
    })) {
      const key = base ? base + '/' + entry.name : entry.name;
      assertClean(key);
      const source = join(root, key);
      if (entry.isDirectory()) visit(key);
      else if (entry.isFile()) files.set(key, digest(readFileSync(source)));
      else {
        const link = readlinkSync(source);
        assert(
          (key.startsWith('.claude/skills/') ||
            (key === '.claude/skills' && link === '../.agents/skills')) &&
            !link.startsWith('/') &&
            inside(realpathSync(root), realpathSync(source)),
          'Unexpected link'
        );
        files.set(key, 'link:' + link);
      }
    }
  }
  visit('');
  return files;
}

function assertSkillName(skill) {
  assert(
    typeof skill === 'string' && /^[a-z][a-z0-9-]*$/.test(skill),
    'Missing or invalid skill name'
  );
}

function checkStarter(source, skill) {
  const reserved = ['design.md', 'components.json'];
  if (skill !== null) {
    assertSkillName(skill);
    reserved.push('.agents/skills/' + skill, '.claude/skills/' + skill);
  }
  for (const file of source.keys()) {
    assert(
      !reserved.some(
        (key) =>
          file.toLowerCase() === key || file.toLowerCase().startsWith(key + '/')
      ),
      'Starter already contains AFDS input'
    );
  }
}

export function skillDirectory(client, sharedSkills, skill) {
  assertSkillName(skill);
  const root =
    client === 'claude-code' && !sharedSkills ? '.claude' : '.agents';
  return `${root}/skills/${skill}`;
}

export function assertRuntimePath(path) {
  assert(
    typeof path === 'string' &&
      /^(references|scripts|assets)\/[a-zA-Z0-9_./-]+$/.test(path) &&
      !path.split('/').some((s) => s === '' || s.startsWith('.')),
    'Invalid runtime path'
  );
}

// only approved runtime files belong in the blind workspace
function runtimeFiles(bundle, skill) {
  const list = join(bundle, 'runtime.json');
  if (!existsSync(list)) return [];
  assert(lstatSync(list).isFile(), 'Bad runtime manifest');
  const manifest = JSON.parse(readFileSync(list, 'utf8'));
  const refs = Object.hasOwn(manifest, skill) ? manifest[skill] : [];
  assert(Array.isArray(refs), 'Expected a list of runtime paths');
  for (const path of refs) assertRuntimePath(path);
  return refs;
}

function collectInputs({
  before,
  target,
  source,
  release,
  inputs,
  directory,
  skill,
}) {
  const added = new Map();
  if (!inputs.length) return added;
  const bundle = realpathSync(release);
  assert(
    !inside(before, bundle) &&
      !inside(bundle, before) &&
      !inside(bundle, target),
    'Keep the release separate'
  );
  function include(key, from) {
    assert(
      !source.has(key) && !added.has(key),
      'Guidance would replace a starter file'
    );
    assert(
      lstatSync(from).isFile() && inside(bundle, realpathSync(from)),
      'Bad release file'
    );
    const data = readFileSync(from);
    assert(data.length > 0, 'Empty release file');
    added.set(key, { from, hash: digest(data) });
  }
  for (const file of inputs.filter((item) => item !== 'skill'))
    include(file, join(bundle, file));
  if (directory) {
    const folder = join(bundle, '.agents/skills', skill);
    assert(
      inside(bundle, realpathSync(folder)) &&
        !existsSync(join(before, directory)),
      'Skill must be new and inside the release'
    );
    include(directory + '/SKILL.md', join(folder, 'SKILL.md'));
    for (const path of runtimeFiles(bundle, skill)) {
      include(directory + '/' + path, join(folder, path));
    }
  }
  return added;
}

function stage(before, target, source, added) {
  const workspace = join(target, 'workspace');
  mkdirSync(target);
  mkdirSync(workspace);
  const expected = new Map(source);
  for (const [key, item] of added) expected.set(key, item.hash);
  for (const [key, hash] of expected) {
    const path = join(workspace, key);
    mkdirSync(dirname(path), { recursive: true });
    if (hash.startsWith('link:')) symlinkSync(hash.slice(5), path);
    else
      copyFileSync(
        added.get(key)?.from ?? join(before, key),
        path,
        constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE
      );
  }
  const staged = inventory(workspace);
  assert.equal(
    fingerprint(staged),
    fingerprint(expected),
    'Staged files differ from plan'
  );
  return staged;
}

export function prepare({
  seed,
  brief,
  condition,
  out,
  release,
  skill = null,
  client = 'codex',
}) {
  assert(['codex', 'claude-code'].includes(client), 'Unsupported client');
  assert(Object.hasOwn(conditions, condition), 'Unknown condition');
  assert(!existsSync(out), 'Choose a fresh output directory');
  const target = join(
    realpathSync(dirname(resolve(out))),
    relative(dirname(resolve(out)), resolve(out))
  );
  const before = realpathSync(seed);
  assert(
    !inside(before, target) && !inside(before, realpathSync(brief)),
    'Keep the prompt and runner outside the seed'
  );
  const source = inventory(before);
  const sharedSkills = source.has('.claude/skills');
  checkStarter(source, skill);
  const inputs = conditions[condition];
  const directory = inputs.includes('skill')
    ? skillDirectory(client, sharedSkills, skill)
    : null;
  const added = collectInputs({
    before,
    target,
    source,
    release,
    inputs,
    directory,
    skill,
  });
  const prompt = readFileSync(brief, 'utf8').replace(
    'Snapshot root: <snapshot>',
    'Snapshot root: .'
  );
  assert(prompt.trim(), 'Empty task');
  const message =
    condition === 'explicit'
      ? `${prompt.trimEnd()}\n\nUse the ${skill} skill before starting this task.\n`
      : prompt;
  const staged = stage(before, target, source, added);
  const receipt = {
    condition,
    client,
    sharedSkills,
    targetSkill: skill,
    basePrompt: digest(prompt),
    prompt: digest(message),
    seed: fingerprint(source),
    workspace: fingerprint(staged),
    fileCount: staged.size,
    skillPath: directory ? directory + '/SKILL.md' : null,
    assets: Object.fromEntries(
      [...added].map(([key, v]) => [key, v.hash]).sort()
    ),
  };
  writeFileSync(join(target, 'message.txt'), message, { flag: 'wx' });
  writeFileSync(
    join(target, 'receipt.json'),
    JSON.stringify(receipt, null, 2) + '\n',
    { flag: 'wx' }
  );
  return receipt;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [seed, brief, condition, out, release, skill, client] =
    process.argv.slice(2);
  if (!out)
    throw new Error('Expected SEED BRIEF CONDITION OUT [RELEASE SKILL CLIENT]');
  console.log(
    JSON.stringify(
      prepare({ seed, brief, condition, out, release, skill, client })
    )
  );
}
