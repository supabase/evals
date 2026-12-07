import {
  appendFileSync,
  existsSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';

/** Writes through a temp file and a rename, so a killed run never leaves half a file. */
export function writeFileAtomic(path: string, content: string): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, content);
  renameSync(tmp, path);
}

/** Parsed JSON, or undefined when the file is missing or does not parse. */
export function readJson<T>(path: string): T | undefined {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

export type AttemptRecord = {
  attempt: number;
  startedAt: number;
  /** Absent on the line written when the attempt starts. */
  outcome?: 'pass' | 'fail' | 'infra_error';
  endedAt?: number;
  error?: string;
};

export function appendAttempt(path: string, record: AttemptRecord): void {
  appendFileSync(path, `${JSON.stringify(record)}\n`);
}

/**
 * Attempts spent on an arm: distinct attempt numbers in `attempts.jsonl`. An
 * attempt counts from the line written when it starts, so one a kill cut short
 * still uses budget.
 */
export function countAttempts(path: string): number {
  if (!existsSync(path)) return 0;
  const numbers = new Set<number>();
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const attempt = (JSON.parse(line) as { attempt?: unknown }).attempt;
      if (typeof attempt === 'number') numbers.add(attempt);
    } catch {
      // A torn last line: the start line before it already counted the attempt.
    }
  }
  return numbers.size;
}

/** What `scenario` would do in a matrix that the arms' CLIs cannot be compared through, if anything. */
export function scenarioProblem(
  scenario: string,
  metadata: { preinstallCli?: boolean; cliVersion?: string }
): string | undefined {
  if (metadata.cliVersion !== undefined) {
    return `scenario ${scenario} pins cliVersion ${metadata.cliVersion}, which would override every arm's CLI`;
  }
  if (metadata.preinstallCli !== true) {
    return `scenario ${scenario} does not set preinstallCli: true, so the agent installs its own CLI and every arm would run the same binary`;
  }
  return undefined;
}
