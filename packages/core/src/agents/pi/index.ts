/**
 * Pi agent. Wires the Pi runner + parser into the public `piAgent` factory and
 * exports the registry definition.
 */

import type { AgentHarness } from '../../index.js';
import type { ReasoningEffortLevel } from '../../eval-metadata.js';
import { createCliAgent } from '../engine.js';
import type { AgentDefinition } from '../types.js';
import {
  DEFAULT_PI_MODEL,
  createPiRunner,
  type PiMcpProtocol,
  type PiModel,
} from './runner.js';
import { piParser } from './parser.js';

export type { PiMcpProtocol, PiModel } from './runner.js';

/**
 * Pi (`@earendil-works/pi-coding-agent`) as an `AgentHarness`.
 * Currently backs only the MCP Apps scenarios and is not in the CLI presets.
 */
export function piAgent(
  options: {
    /** `provider/id`, e.g. `openai/gpt-6-luna`. */
    model?: PiModel;
    /** Override the pinned CLI version. */
    cliVersion?: string;
    reasoningEffort?: ReasoningEffortLevel;
    /** MCP protocol revision for every server; Pi defaults to `auto`. */
    mcpProtocol?: PiMcpProtocol;
    /**
     * MCP Apps client support through pi-mcp-adapter, which replaces Pi's
     * built-in MCP: advertises the UI capability and hides app-only tools.
     */
    mcpApps?: boolean;
  } = {}
): AgentHarness {
  const model = options.model ?? DEFAULT_PI_MODEL;
  return createCliAgent(
    createPiRunner(model, {
      mcpProtocol: options.mcpProtocol,
      mcpApps: options.mcpApps,
    }),
    piParser,
    {
      model,
      cliVersion: options.cliVersion,
      reasoningEffort: options.reasoningEffort,
    }
  );
}

/** Runner + parser pairing for the agent registry (id comes from `runner.id`). */
export const piDefinition: AgentDefinition = {
  runner: createPiRunner(DEFAULT_PI_MODEL),
  parser: piParser,
};
