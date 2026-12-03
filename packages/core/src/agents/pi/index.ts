/**
 * Pi agent. Wires the Pi runner + parser into the public `piAgent` factory and
 * exports the registry definition and the optional extensions.
 */

import type { AgentHarness } from '../../index.js';
import type { ReasoningEffortLevel } from '../../eval-metadata.js';
import { createCliAgent } from '../engine.js';
import type { AgentDefinition } from '../types.js';
import {
  DEFAULT_PI_MODEL,
  createPiRunner,
  type PiExtension,
  type PiMcpProtocol,
  type PiModel,
} from './runner.js';
import { piParser } from './parser.js';

export type { PiExtension, PiMcpProtocol, PiModel } from './runner.js';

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
    extensions?: PiExtension[];
  } = {}
): AgentHarness {
  const model = options.model ?? DEFAULT_PI_MODEL;
  return createCliAgent(
    createPiRunner(model, {
      mcpProtocol: options.mcpProtocol,
      extensions: options.extensions,
    }),
    piParser,
    {
      model,
      cliVersion: options.cliVersion,
      reasoningEffort: options.reasoningEffort,
    }
  );
}

/**
 * MCP Apps client support: advertises the UI capability, hides app-only tools,
 * and keeps `_meta` out of the model's view. Replaces Pi's built-in MCP client.
 */
export const piMcpAppsExtension: PiExtension = {
  name: 'mcp-apps',
  entry: new URL('./mcp-apps-extension.ts', import.meta.url),
  flags: ['--no-mcp'],
};

/** Runner + parser pairing for the agent registry (id comes from `runner.id`). */
export const piDefinition: AgentDefinition = {
  runner: createPiRunner(DEFAULT_PI_MODEL),
  parser: piParser,
};
