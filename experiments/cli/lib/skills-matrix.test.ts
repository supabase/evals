import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  SKILLS_CONTENT,
  skillsExperimentConfig,
  skillsExperimentName,
  type SkillsExperimentParts,
} from './skills-matrix.js';

const EXPERIMENTS_DIR = new URL('../', import.meta.url);
const SKILLS_DIR = new URL('../../../skills/', import.meta.url);
const SUFFIX = '.experiment.ts';

const skillsFiles = readdirSync(EXPERIMENTS_DIR).filter(
  (file) => file.endsWith(SUFFIX) && file.includes('-skills-')
);

describe('skills experiment files', () => {
  it('exist', () => {
    expect(skillsFiles.length).toBeGreaterThan(0);
  });

  it.each(skillsFiles)('%s is named after its parts', async (file) => {
    const mod = (await import(new URL(file, EXPERIMENTS_DIR).href)) as {
      parts: SkillsExperimentParts;
    };
    expect(`${skillsExperimentName(mod.parts)}${SUFFIX}`).toBe(file);
  });
});

describe('skillsExperimentConfig', () => {
  const base = {
    model: 'codex-gpt-6-luna',
    topic: 'db-query',
    content: 'beta39',
  } as const;

  it('gives each arm only its own skills', () => {
    expect(skillsExperimentConfig({ ...base, arm: 'a-none' }).skills).toEqual(
      []
    );
    expect(skillsExperimentConfig({ ...base, arm: 'b-cli' }).skills).toEqual([
      'supabase-cli@beta-3.6.0-beta.39',
    ]);
    expect(
      skillsExperimentConfig({ ...base, arm: 'c-agent-skills' }).skills
    ).toEqual(['supabase', 'supabase-postgres-best-practices']);
  });

  it('runs every arm on the same CLI', () => {
    const ids = (['a-none', 'b-cli', 'c-agent-skills'] as const).map(
      (arm) => skillsExperimentConfig({ ...base, arm }).localStack.id
    );
    expect(new Set(ids).size).toBe(1);
  });
});

describe('SKILLS_CONTENT', () => {
  it.each(Object.entries(SKILLS_CONTENT))(
    '%s snapshot was rendered from the CLI the arms run',
    (_, content) => {
      const folder = fileURLToPath(new URL(content.skill, SKILLS_DIR));
      expect(existsSync(`${folder}/SKILL.md`)).toBe(true);
      const snapshot = JSON.parse(
        readFileSync(`${folder}.snapshot.json`, 'utf8')
      ) as { cliVersion?: string; cliSha?: string };
      if ('cliVersion' in content.cli) {
        expect(snapshot.cliVersion).toBe(content.cli.cliVersion);
      } else {
        expect(snapshot.cliSha).toBe(content.cli.cliRevision);
      }
    }
  );
});
