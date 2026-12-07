// Run: pnpm --filter @supabase-evals/framework test:cli-lib
import type { CliCallEntry, ToolCallRecord } from '@supabase-evals/core';
import { describe, expect, it } from 'vitest';
import {
  cliCallsFromLog,
  commandIdentity,
  ranCommand,
} from './cli-calls-log.js';

const entry = (
  argv: string[],
  exit: number,
  caller: CliCallEntry['caller'] = 'agent'
): CliCallEntry => ({
  argv,
  exit,
  ts: '2026-01-01T00:00:00.000Z',
  caller,
  cwd: '/home/node/workspace',
  armId: 'a1',
  env: {},
  stderrTail: '',
});

const shell = (command: string): ToolCallRecord =>
  ({
    tool: { kind: 'other', toolName: 'bash' },
    body: { command },
    command,
  }) as ToolCallRecord;

describe('commandIdentity', () => {
  it('reads a namespace, skips flags and stops at arguments', () => {
    expect(commandIdentity(['spark', 'db', 'query', 'select 1'])).toEqual({
      ns: 'spark',
      cmd: 'db query',
    });
    expect(
      commandIdentity(['--workdir', 'app', 'migration', 'new', 'create_notes'])
    ).toEqual({ cmd: 'migration new' });
    expect(commandIdentity(['link', '--project-ref', 'abc'])).toEqual({
      cmd: 'link',
    });
    expect(commandIdentity(['start', '-x', 'vector'])).toEqual({
      cmd: 'start',
    });
  });
});

describe('cliCallsFromLog', () => {
  it('keeps a failed and a successful call from one shell call apart', () => {
    const calls = cliCallsFromLog({
      // One tool call ran both; the log has one entry per CLI call.
      toolCalls: [
        shell('supabase migration new || supabase migration new notes'),
      ],
      cliCalls: [
        entry(['migration', 'new'], 1),
        entry(['migration', 'new', 'notes'], 0),
      ],
    });
    expect(calls.source).toBe('log');
    expect(calls.calls.map((c) => [c.cmd, c.exit])).toEqual([
      ['migration new', 1],
      ['migration new', 0],
    ]);
    expect(
      ranCommand(calls, { cmd: 'migration new' }, { succeeded: true })
    ).toBe(true);
  });

  it('counts --help apart and never lets it satisfy a command check', () => {
    const calls = cliCallsFromLog({
      toolCalls: [],
      cliCalls: [
        entry(['db', 'query', '--help'], 0),
        entry(['help', 'db'], 0),
        entry(['db', 'push', '-h'], 0),
      ],
    });
    expect(calls.helpCalls).toHaveLength(3);
    expect(calls.calls).toEqual([]);
    expect(ranCommand(calls, { cmd: 'db query' })).toBe(false);
  });

  it('matches a namespaced command only in its namespace', () => {
    const calls = cliCallsFromLog({
      toolCalls: [],
      cliCalls: [entry(['spark', 'db', 'query', 'select 1'], 0)],
    });
    expect(ranCommand(calls, { ns: 'spark', cmd: 'db query' })).toBe(true);
    expect(ranCommand(calls, { cmd: 'db query' })).toBe(false);
  });

  it('ignores harness calls', () => {
    const calls = cliCallsFromLog({
      toolCalls: [],
      cliCalls: [
        entry(['start'], 0, 'harness'),
        entry(['status', '-o', 'json'], 0, 'harness'),
        entry(['db', 'query', 'select 1'], 1),
      ],
    });
    expect(calls.calls.map((c) => c.cmd)).toEqual(['db query']);
    expect(ranCommand(calls, { cmd: 'start' })).toBe(false);
  });

  it('falls back to the transcript without a call log', () => {
    const calls = cliCallsFromLog({
      toolCalls: [
        shell('cd app && supabase spark db query "select 1"'),
        shell('supabase db push --help'),
        shell('ls'),
      ],
    });
    expect(calls.source).toBe('transcript');
    expect(calls.calls).toEqual([
      {
        argv: ['spark', 'db', 'query', 'select 1'],
        ns: 'spark',
        cmd: 'db query',
        cwd: 'app',
      },
    ]);
    // findSupabaseInvocations drops --help calls, so the fallback has none.
    expect(calls.helpCalls).toEqual([]);
    expect(ranCommand(calls, { ns: 'spark', cmd: 'db query' })).toBe(true);
    // No exit status in a transcript.
    expect(
      ranCommand(calls, { ns: 'spark', cmd: 'db query' }, { succeeded: true })
    ).toBe(false);
  });
});
