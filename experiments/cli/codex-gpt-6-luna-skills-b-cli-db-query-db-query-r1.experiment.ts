import {
  skillsExperiment,
  type SkillsExperimentParts,
} from './lib/skills-matrix.js';

export const parts: SkillsExperimentParts = {
  model: 'codex-gpt-6-luna',
  arm: 'b-cli',
  topic: 'db-query',
  content: 'db-query-r1',
};

export default skillsExperiment(parts);
