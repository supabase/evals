import {
  skillsExperiment,
  type SkillsExperimentParts,
} from './lib/skills-matrix.js';

export const parts: SkillsExperimentParts = {
  model: 'codex-gpt-6-luna',
  arm: 'c-agent-skills',
  topic: 'db-query',
  content: 'beta39',
};

export default skillsExperiment(parts);
