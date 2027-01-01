import { readFileSync } from 'node:fs';
import {
  claudeCodeAgent,
  defineExperiment,
  platformLiteRuntime,
  type ExperimentConfig,
  type McpServerDefinition,
} from '@supabase-evals/core';

const source = (file: string) =>
  readFileSync(new URL(file, import.meta.url), 'utf8');

const NAVIGATOR_SOURCE = source('./docs-navigator.mjs');
const TREE_NAVIGATOR_SOURCE = source('./docs-tree-navigator.mjs');

interface DocsNavOptions {
  tree?: boolean;
}

function docsNavigatorMcpServer({ tree }: DocsNavOptions): McpServerDefinition {
  return {
    name: tree ? 'docs-tree-navigator' : 'docs-navigator',
    async createConfig() {
      return {
        config: {
          command: 'node',
          args: [
            '--input-type=module',
            '-e',
            tree ? TREE_NAVIGATOR_SOURCE : NAVIGATOR_SOURCE,
          ],
          env: {
            [tree ? 'DOCS_TREE_NAVIGATOR_SERVE' : 'DOCS_NAVIGATOR_SERVE']: '1',
          },
        },
      };
    },
  };
}

export function docsNavExperiment(
  options: DocsNavOptions = {}
): ExperimentConfig {
  return defineExperiment({
    agent: claudeCodeAgent({
      model: 'claude-sonnet-5-5',
      reasoningEffort: 'medium',
      tools: [],
    }),
    runtime: platformLiteRuntime({
      mcpServers: [docsNavigatorMcpServer(options)],
    }),
    skills: [],
  });
}
