import {
  skillsExperiment,
  type SkillsExperimentParts,
} from './lib/skills-matrix.js';

export const parts: SkillsExperimentParts = {
  model: 'codex-gpt-6-luna',
  arm: 'a-none',
  topic: 'db-query',
  content: 'beta39',
};

export default skillsExperiment(parts);
