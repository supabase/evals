import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_RUN_METRIC_MARKERS } from '@supabase-evals/core';
import { describe, expect, it } from 'vitest';
import { collectRows } from '../run-matrix.js';
import {
  appendAttempt,
  countAttempts,
  readJson,
  scenarioProblem,
  writeFileAtomic,
} from './files.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'matrix-files-'));

describe('result files', () => {
  it('writes atomically and reads a torn file as absent', () => {
    const dir = tmp();
    const path = join(dir, 'result.json');
    writeFileAtomic(path, '{"a":1}');
    expect(readJson(path)).toEqual({ a: 1 });
    expect(readdirSync(dir)).toEqual(['result.json']);
    // What a kill mid-write used to leave behind.
    writeFileSync(path, '{"a":');
    expect(readJson(path)).toBeUndefined();
    expect(readJson(join(dir, 'missing.json'))).toBeUndefined();
  });

  it('counts an attempt from its start line, once', () => {
    const dir = tmp();
    const path = join(dir, 'attempts.jsonl');
    expect(countAttempts(path)).toBe(0);
    appendAttempt(path, { attempt: 1, startedAt: 1 });
    // Killed before an end line: the attempt still used budget.
    expect(countAttempts(path)).toBe(1);
    appendAttempt(path, {
      attempt: 1,
      startedAt: 1,
      outcome: 'infra_error',
      endedAt: 2,
    });
    appendAttempt(path, { attempt: 2, startedAt: 3 });
    writeFileSync(path, `${'{"attempt":1}\n{"attempt":2}\n'}{"attem`);
    expect(countAttempts(path)).toBe(2);
  });
});

describe('scenarioProblem', () => {
  it('refuses scenarios where the arm CLI is not the one that runs', () => {
    expect(scenarioProblem('s', { preinstallCli: true })).toBeUndefined();
    expect(scenarioProblem('s', { preinstallCli: false })).toMatch(
      /installs its own CLI/
    );
    expect(scenarioProblem('s', {})).toMatch(/installs its own CLI/);
    expect(
      scenarioProblem('s', { preinstallCli: true, cliVersion: '1.2.3' })
    ).toMatch(/pins cliVersion/);
  });
});

describe('collectRows', () => {
  it('reads tokens and cost back, and counts every attempt of an interrupted arm', () => {
    const dir = tmp();
    const block = {
      scenario: 's1',
      agent: 'claude-code',
      rep: 1,
      arms: ['a1', 'a2'],
    };
    const dirFor = (_b: unknown, armId: string) => join(dir, armId);
    mkdirSync(dirFor(block, 'a1'));
    mkdirSync(dirFor(block, 'a2'));
    writeFileSync(
      join(dirFor(block, 'a1'), 'result.json'),
      JSON.stringify({
        passed: true,
        matrix: { outcome: 'pass', attempt: 2 },
        costUsd: 0.5,
        usage: [
          {
            inputTokens: 900,
            cacheReadInputTokens: 500,
            cacheWriteInputTokens: 100,
            outputTokens: 40,
          },
        ],
      })
    );
    appendAttempt(join(dirFor(block, 'a1'), 'attempts.jsonl'), {
      attempt: 1,
      startedAt: 1,
      outcome: 'infra_error',
    });
    appendAttempt(join(dirFor(block, 'a1'), 'attempts.jsonl'), {
      attempt: 2,
      startedAt: 2,
      outcome: 'pass',
    });
    appendAttempt(join(dirFor(block, 'a2'), 'attempts.jsonl'), {
      attempt: 1,
      startedAt: 1,
    });
    const rows = collectRows(
      [block],
      dirFor,
      () => 'exp',
      DEFAULT_RUN_METRIC_MARKERS
    );
    expect(rows[0]).toMatchObject({
      armId: 'a1',
      outcome: 'pass',
      attempts: 2,
      costUsd: 0.5,
      usage: { input: 900, cacheRead: 500, cacheWrite: 100, output: 40 },
    });
    expect(rows[1]).toMatchObject({
      armId: 'a2',
      outcome: 'missing',
      attempts: 1,
    });
  });
});
