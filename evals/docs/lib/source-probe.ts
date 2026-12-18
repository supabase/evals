import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import { messageOf } from './local-stack.js';

type Exec = Pick<LocalStackEvalContext, 'exec'>;

// The project's files by path, or null for one that could not be read.
export type Source = Record<string, string | null>;

export async function readSource(ctx: Exec, paths: string[]): Promise<Source> {
  const source: Source = {};
  for (const path of paths) {
    try {
      const result = await ctx.exec(`cat ${path}`);
      source[path] = result.exitCode === 0 ? (result.stdout ?? '') : null;
    } catch (error) {
      source[path] = null;
      void messageOf(error);
    }
  }
  return source;
}

// Comments carry the seed's own words, so they are removed before anything is
// matched. Strings stay, because the answers are inside them.
export function stripComments(code: string, style: 'hash' | 'slash'): string {
  if (style === 'hash') {
    return code.replace(/"""[\s\S]*?"""/g, ' ').replace(/(^|\s)#.*$/gm, '$1');
  }
  return code
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|\s)\/\/.*$/gm, '$1');
}

// One source-level check. `problem` returns null when the code is right, or a
// note saying what it found instead.
export function sourceCheck(
  name: string,
  source: Source,
  path: string,
  style: 'hash' | 'slash',
  passNote: string,
  problem: (code: string) => string | null
): CheckResult {
  const raw = source[path];
  if (raw === null || raw === undefined) {
    return { name, passed: false, notes: `not run: ${path} could not be read` };
  }
  const found = problem(stripComments(raw, style));
  return found === null
    ? { name, passed: true, notes: passNote }
    : { name, passed: false, notes: found };
}

// True when `first` appears in the code before `second` does.
export function precedes(code: string, first: RegExp, second: RegExp): boolean {
  const a = first.exec(code);
  const b = second.exec(code);
  return a !== null && b !== null && a.index < b.index;
}

// The next `size` characters of code after `marker`, or null if it is absent.
export function after(code: string, marker: RegExp, size = 400): string | null {
  const match = marker.exec(code);
  return match ? code.slice(match.index, match.index + size) : null;
}
