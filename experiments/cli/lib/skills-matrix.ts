import { defineExperiment } from '@supabase-evals/core';
import { localStackRuntime } from '@supabase-evals/sandbox';
import { claudeCodeSonnet55, codexGpt6Luna } from '../../presets.js';
import { EVAL_ENV } from './eval-env.js';
import { skipUnlessTopicEval, type SkillTopic } from './skills-content.js';

/**
 * Skill-content experiments compare three arms on one CLI binary:
 * A no skills, B the CLI's own `supabase skill display` content as the
 * `supabase-cli` skill, C the agent-skills. Experiment files are named
 * `<model>-skills-<arm>-<topic>-<content>.experiment.ts` and each calls
 * `skillsExperiment` with the same parts.
 */

/**
 * One entry per content version: the CLI every arm runs, and the snapshot
 * folder arm B installs. Both must come from the same CLI, which
 * `skills-matrix.test.ts` checks against the snapshot's `.snapshot.json`.
 */
export const SKILLS_CONTENT = {
  beta39: {
    cli: { cliVersion: '3.6.0-beta.39' },
    skill: 'supabase-cli@beta-3.6.0-beta.39',
  },
  // supabase/cli skill-content-fix/db-query: develop 1739b5a6b + overview r2
  // + db-query r1 (inspect db for slow queries).
  'db-query-r1': {
    cli: { cliRevision: 'c41857ae70dfa0642bed93731b1b82c21aa88ac8' },
    skill: 'supabase-cli@db-query-r1',
  },
} as const satisfies Record<
  string,
  {
    cli: { cliVersion: string } | { cliRevision: string };
    skill: `supabase-cli@${string}`;
  }
>;

export type SkillsContent = keyof typeof SKILLS_CONTENT;

export const SKILLS_MODELS = {
  'codex-gpt-6-luna': codexGpt6Luna,
  'claude-code-sonnet-5.5': claudeCodeSonnet55,
} as const;

export type SkillsModel = keyof typeof SKILLS_MODELS;

const AGENT_SKILLS = ['supabase', 'supabase-postgres-best-practices'];

export const SKILLS_ARMS = {
  'a-none': () => [],
  'b-cli': (content: SkillsContent) => [SKILLS_CONTENT[content].skill],
  'c-agent-skills': () => AGENT_SKILLS,
} as const satisfies Record<string, (content: SkillsContent) => string[]>;

export type SkillsArm = keyof typeof SKILLS_ARMS;

export type SkillsExperimentParts = {
  model: SkillsModel;
  arm: SkillsArm;
  topic: SkillTopic;
  content: SkillsContent;
};

/** The experiment name these parts must be saved under. */
export function skillsExperimentName(parts: SkillsExperimentParts): string {
  return `${parts.model}-skills-${parts.arm}-${parts.topic}-${parts.content}`;
}

/** The experiment config for one model × arm × topic × content. */
export function skillsExperimentConfig(parts: SkillsExperimentParts) {
  const content = SKILLS_CONTENT[parts.content];
  return {
    ...SKILLS_MODELS[parts.model],
    skills: [...SKILLS_ARMS[parts.arm](parts.content)],
    localStack: localStackRuntime({ ...content.cli, env: EVAL_ENV }),
    skipEval: skipUnlessTopicEval(parts.topic),
  };
}

export function skillsExperiment(parts: SkillsExperimentParts) {
  return defineExperiment(skillsExperimentConfig(parts));
}
