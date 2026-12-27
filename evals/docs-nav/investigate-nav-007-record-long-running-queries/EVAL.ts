import { docsNavScorer } from '../lib/navigation.js';

export const GROUP = 'placement';

export const TARGETS = ['guides/observability/log-slow-queries'];

export default docsNavScorer(TARGETS, import.meta.url, { group: GROUP });
