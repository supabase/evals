import type { ReasoningEffortLevel } from '../../eval-metadata.js';
import { createCliAgent } from '../engine.js';
import type { AgentDefinition } from '../types.js';
import { piParser } from './parser.js';
import { createPiRunner } from './runner.js';

const defaultModel = 'openai/gpt-6-luna';

export function piAgent({
  model = defaultModel,
  cliVersion,
  reasoningEffort,
  mcpApps = false,
}: {
  model?: string;
  cliVersion?: string;
  reasoningEffort?: ReasoningEffortLevel;
  /** Use the headless MCP Apps adapter instead of Pi's built-in client. */
  mcpApps?: boolean;
} = {}) {
  return createCliAgent(createPiRunner(model, mcpApps), piParser, {
    model,
    cliVersion,
    reasoningEffort,
  });
}

export const piDefinition: AgentDefinition = {
  runner: createPiRunner(defaultModel, false),
  parser: piParser,
};
