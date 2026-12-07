/**
 * CLI-agent engine — the generic orchestration shared by every CLI agent.
 *
 * `aiSdkAgent` drives the model loop in-process: we own the tools and record
 * the transcript as it happens. A CLI agent (Claude Code, Codex, …) is the
 * opposite — its own harness with its own tools, loop, and MCP client. So we
 * run it inside the eval sandbox and parse the transcript it produces.
 *
 * Three concerns are split so each lives in one place:
 *   - runner (`./<agent>/runner.ts`): install + exec + permission flags + MCP
 *     config format/placement — everything CLI-shaped.
 *   - parser (`./<agent>/parser.ts`): raw transcript → canonical events.
 *   - composition (here): `createCliAgent(runner, parser)` does the generic
 *     orchestration (stage prompts, rewrite MCP hosts, run, parse, adapt) and
 *     produces an `AgentHarness`.
 *
 * Each agent's `./<agent>/index.ts` wires its own runner + parser into a public
 * factory by calling `createCliAgent`. This engine knows nothing about any
 * specific agent, so adding one never touches this file.
 */

import { rmSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import type { AgentHarness, AgentRunResult, TranscriptPart } from '../index.js';
import type { ModelProvider, ReasoningEffortLevel } from '../eval-metadata.js';
import { adaptTranscript } from '../parsers/adapt.js';
import type { AgentTranscriptParser } from '../parsers/types.js';
import type { AgentRunner } from './types.js';
import {
  SCRATCH,
  USER_PROMPT_PATH,
  processStopReason,
  requireEnv,
  rewriteLoopback,
  writeSandboxFile,
} from './shared.js';

// Absolute because `copyToHost` can't expand `$HOME`.
const SESSION_ARCHIVE_STAGING_DIR = '/tmp/eval-session-archive';

function modelProviderForAgent(id: AgentRunner['id']): ModelProvider {
  switch (id) {
    case 'claude-code':
      return 'anthropic';
    case 'codex':
      return 'openai';
    case 'grok':
      return 'spacexai';
    case 'opencode':
      throw new Error(
        'opencode is multi-provider; its runner sets `modelProvider` from the model id'
      );
    case 'ai-sdk':
      throw new Error('ai-sdk agents are not created through createCliAgent');
    case 'oracle':
      throw new Error('the oracle agent is not created through createCliAgent');
  }
}

/** Compose a runner + parser into an `AgentHarness`. */
export function createCliAgent<M extends string = string>(
  runner: AgentRunner<M>,
  parser: AgentTranscriptParser,
  options: {
    model: M;
    cliVersion?: string;
    reasoningEffort?: ReasoningEffortLevel;
  }
): AgentHarness {
  const version = options.cliVersion ?? runner.defaultCliVersion;
  return {
    id: runner.id,
    modelId: options.model,
    metadata: {
      agent: runner.id,
      // A multi-provider runner (e.g. opencode) sets its own `modelProvider`
      // from the model id; single-provider agents derive it from the agent id.
      modelProvider: runner.modelProvider ?? modelProviderForAgent(runner.id),
      modelId: options.model,
      ...(options.reasoningEffort
        ? { reasoningEffort: options.reasoningEffort }
        : {}),
    },
    runsInSandbox: true,
    assertReady() {
      requireApiKey(runner);
    },
    async run(args): Promise<AgentRunResult> {
      const apiKey = requireApiKey(runner);
      const sandbox = args.sandbox;
      if (!sandbox) {
        throw new Error(
          `${runner.displayName} is a CLI agent and needs a sandbox to run in.`
        );
      }

      // A CLI agent runs with the system prompt it ships with; the harness has
      // no way to add to it that is the same across CLIs (Codex and OpenCode
      // have no flag at all), and the eval measures the agent as shipped. Refuse
      // rather than drop, so a misconfigured experiment fails loudly.
      if (args.systemPrompt) {
        throw new Error(
          `${runner.displayName} is a CLI agent and runs with its own system prompt; ` +
            'the harness must pass an empty one. Put task-specific instructions in the user prompt.'
        );
      }

      await runner.install(sandbox, version, apiKey);

      // Stage the user prompt into the sandbox scratch dir (outside the workspace).
      await sandbox.exec(`mkdir -p ${SCRATCH}`);
      await writeSandboxFile(sandbox, USER_PROMPT_PATH, args.userPrompt);

      const start = Date.now();
      const { command, raw } = await runner.exec({
        sandbox,
        model: options.model,
        apiKey,
        userPromptPath: USER_PROMPT_PATH,
        // Rewrite loopback hosts so in-container MCP servers can reach host-side
        // platform-lite; the runner writes them in its own config format.
        mcpServers: rewriteLoopback(args.mcpServers ?? {}),
        reasoningEffort: options.reasoningEffort,
        timeoutSec: args.timeoutSec,
        controlledTools: args.controlledTools,
      });
      const { events } = raw
        ? parser.parseTranscript(raw, {
            mcpServerNames: Object.keys(args.mcpServers ?? {}),
          })
        : { events: [] };
      const archiveSession = async () => {
        const archivePath = args.sessionArchivePath;
        if (!runner.sessionDir || !archivePath) return;
        // Keeps a failed archive from leaving a --force rerun's old one behind.
        rmSync(archivePath, { force: true });
        const staged = `${SESSION_ARCHIVE_STAGING_DIR}/${basename(archivePath)}`;
        const tar = await sandbox.exec(
          `mkdir -p ${SESSION_ARCHIVE_STAGING_DIR} && tar -czf ${staged} --exclude=auth.json -C ${runner.sessionDir} .`
        );
        if (tar.ok) {
          await sandbox.copyToHost(
            SESSION_ARCHIVE_STAGING_DIR,
            dirname(archivePath)
          );
        }
      };
      // Both only read the session files, so neither waits on the other.
      const [enriched] = await Promise.all([
        runner.enrichEvents?.(sandbox, events),
        archiveSession(),
      ]);
      const adapted = adaptTranscript(events);

      // Surface run failures that would otherwise be invisible in results
      // (visible under --debug): the CLI's own error events, or a run that
      // died before streaming any events at all.
      const errorEvents = events.filter((e) => e.type === 'error');
      for (const e of errorEvents) {
        console.error(`[${runner.displayName}] ${e.content}`);
      }
      if (events.length === 0) {
        console.error(
          `[${runner.displayName}] produced no transcript events (exit ${command.exitCode}).\nstdout:\n${command.stdout}\nstderr:\n${command.stderr}`
        );
      }

      return {
        // The final report is the transcript's closing assistant message — the
        // CLI's stdout is JSONL, not prose.
        agentReport: adapted.agentReport,
        toolCalls: adapted.toolCalls,
        transcript: adapted.transcript,
        stoppedReason:
          runner.deriveStopReason?.(raw, command) ?? processStopReason(command),
        exitCode: command.exitCode,
        usage: runner.extractUsage?.(raw, options.model),
        costUsd: runner.extractCostUsd?.(raw),
        stepCount:
          (enriched ? enriched.stepCount : undefined) ??
          runner.extractStepCount?.(raw),
        // 0 when the task's time is unknown or it never ran.
        durationMs: taskDurationMs(adapted.transcript, enriched?.promptAt) ?? 0,
        startedAt: start,
        promptAt: enriched ? enriched.promptAt : undefined,
      };
    },
  };
}

/**
 * Time from the prompt to the last transcript event, the same window as the
 * `task` span. Both ends come from the sandbox clock.
 */
export function taskDurationMs(
  transcript: TranscriptPart[],
  promptAt: number | undefined
): number | undefined {
  const times = transcript.flatMap((part) => [
    part.ts ?? 0,
    part.type === 'tool_call' ? (part.resultTs ?? 0) : 0,
  ]);
  const lastAt = Math.max(0, ...times);
  return promptAt && lastAt > promptAt ? lastAt - promptAt : undefined;
}

function requireApiKey(runner: AgentRunner): string {
  return requireEnv(
    runner.apiKeyEnvVar,
    `Set it to run ${runner.displayName} (${runner.id}) evals.`
  );
}
