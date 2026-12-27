import { docsNavScorer } from '../lib/navigation.js';

export const GROUP = 'placement';

export const TARGETS = [
  'guides/integrations/vercel-preview-branches',
  'guides/deployment/branching/github-integration',
];

export default docsNavScorer(TARGETS, import.meta.url, { group: GROUP });
