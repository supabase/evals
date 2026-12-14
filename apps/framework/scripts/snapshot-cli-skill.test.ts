import { describe, expect, it } from 'vitest';
import {
  buildSkillMarkdown,
  parseSnapshotArgs,
  skillPaths,
} from './snapshot-cli-skill.js';

describe('parseSnapshotArgs', () => {
  it('reads a sha and a variant', () => {
    expect(parseSnapshotArgs(['abc123', '--variant', 'db-query-r1'])).toEqual({
      sha: 'abc123',
      variant: 'db-query-r1',
    });
  });

  it('reads a released version and strips a leading v', () => {
    expect(
      parseSnapshotArgs([
        '--cli-version',
        'v3.6.0-beta.39',
        '--variant',
        'beta-3.6.0-beta.39',
      ])
    ).toEqual({ cliVersion: '3.6.0-beta.39', variant: 'beta-3.6.0-beta.39' });
  });

  it('reads a sha with a local checkout', () => {
    expect(
      parseSnapshotArgs(['abc', '--checkout', '/x/cli', '--variant', 'r1'])
    ).toEqual({ sha: 'abc', checkout: '/x/cli', variant: 'r1' });
    expect(() =>
      parseSnapshotArgs([
        '--cli-version',
        '3.6.0',
        '--checkout',
        '/x',
        '--variant',
        'x',
      ])
    ).toThrow(/--checkout/);
  });

  it('needs a variant and exactly one CLI source', () => {
    expect(() => parseSnapshotArgs(['abc123'])).toThrow(/--variant/);
    expect(() => parseSnapshotArgs(['--variant', 'x'])).toThrow(/exactly one/);
    expect(() =>
      parseSnapshotArgs(['abc', '--cli-version', '3.6.0', '--variant', 'x'])
    ).toThrow(/exactly one/);
  });

  it('rejects bad values and unknown options', () => {
    expect(() => parseSnapshotArgs(['abc', '--variant'])).toThrow();
    expect(() => parseSnapshotArgs(['abc', '--variant', '../x'])).toThrow();
    expect(() =>
      parseSnapshotArgs(['--cli-version', 'beta', '--variant', 'x'])
    ).toThrow(/invalid --cli-version/);
    expect(() => parseSnapshotArgs(['--nope'])).toThrow();
  });
});

describe('skillPaths', () => {
  it('uses supabase-cli@<variant>', () => {
    const { skillDir, snapshotPath } = skillPaths('db-query-r1');
    expect(skillDir).toMatch(/skills\/supabase-cli@db-query-r1$/);
    expect(snapshotPath).toMatch(
      /skills\/supabase-cli@db-query-r1\.snapshot\.json$/
    );
  });
});

describe('buildSkillMarkdown', () => {
  it('adds frontmatter, the overview and a topic index', () => {
    const md = buildSkillMarkdown('# Overview\n', ['db-query']);
    expect(md).toMatch(/^---\nname: supabase-cli\ndescription: "/);
    expect(md).toContain('# Overview\n');
    expect(md).toContain('Topic `db-query` is in `references/db-query.md`.');
  });
});
