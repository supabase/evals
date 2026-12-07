/**
 * The oracle agent: runs a scenario's reference solution instead of a model.
 * The runner mounts `<evalDir>/ORACLE.sh` (and `ORACLE.answer`, when present)
 * under /opt/oracle for oracle runs only; the oracle runs the script as one
 * shell call, as the agent, so the CLI wrapper logs each call inside it as
 * `caller: agent`. No model, no key.
 */

import type { AgentHarness, AgentRunResult } from '../index.js';
import { adaptTranscript } from '../parsers/adapt.js';
import type { TranscriptEvent } from '../transcript/types.js';
import { processStopReason, shellQuote } from './shared.js';

export const ORACLE_DIR = '/opt/oracle';
export const ORACLE_SCRIPT_PATH = `${ORACLE_DIR}/ORACLE.sh`;
export const ORACLE_ANSWER_PATH = `${ORACLE_DIR}/ORACLE.answer`;
/** Model id recorded for oracle runs. */
export const ORACLE_MODEL_ID = 'oracle';

export function oracleAgent(): AgentHarness {
  return {
    id: 'oracle',
    modelId: ORACLE_MODEL_ID,
    metadata: {
      agent: 'oracle',
      modelProvider: 'none',
      modelId: ORACLE_MODEL_ID,
    },
    runsInSandbox: true,
    assertReady() {},
    async run(args): Promise<AgentRunResult> {
      const sandbox = args.sandbox;
      if (!sandbox) throw new Error('The oracle agent needs a sandbox.');
      if (args.systemPrompt) {
        throw new Error('The oracle agent takes no system prompt.');
      }

      const command = `ARM=${shellQuote(args.arm?.buildArm ?? args.arm?.id ?? '')} bash ${ORACLE_SCRIPT_PATH}`;
      const startedAt = Date.now();
      const result = await sandbox.exec(command, {
        timeoutMs: args.timeoutSec * 1000,
      });
      const endedAt = Date.now();
      const answer = await sandbox.exec(
        `if [ -f ${ORACLE_ANSWER_PATH} ]; then cat ${ORACLE_ANSWER_PATH}; fi`
      );
      const agentReport = answer.ok ? answer.stdout.trim() : '';

      const events: TranscriptEvent[] = [
        {
          type: 'tool_call',
          timestamp: new Date(startedAt).toISOString(),
          tool: {
            name: 'shell',
            originalName: 'bash',
            call: { kind: 'other', toolName: 'bash' },
            id: 'oracle',
            args: { command },
            command,
            cwd: sandbox.workspace,
          },
        },
        {
          type: 'tool_result',
          timestamp: new Date(endedAt).toISOString(),
          tool: {
            name: 'shell',
            originalName: 'bash',
            id: 'oracle',
            result: {
              exit_code: result.exitCode,
              stdout: result.stdout,
              stderr: result.stderr,
            },
            success: result.ok,
          },
        },
        ...(agentReport
          ? [
              {
                type: 'message' as const,
                role: 'assistant' as const,
                content: agentReport,
                timestamp: new Date(endedAt).toISOString(),
              },
            ]
          : []),
      ];
      const adapted = adaptTranscript(events);
      return {
        agentReport,
        toolCalls: adapted.toolCalls,
        transcript: adapted.transcript,
        stoppedReason: processStopReason(result),
        exitCode: result.exitCode,
        durationMs: endedAt - startedAt,
        startedAt,
      };
    },
  };
}
