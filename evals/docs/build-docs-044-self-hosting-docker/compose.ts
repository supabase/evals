import type { CheckResult } from '@supabase-evals/core';
import { type Env, envValue, type ProjectFiles } from './project.js';

const REQUIRED = [
  { service: 'auth', variable: 'GOTRUE_JWT_KEYS', source: 'JWT_KEYS' },
  { service: 'rest', variable: 'PGRST_JWT_SECRET', source: 'JWT_JWKS' },
  { service: 'realtime', variable: 'API_JWT_JWKS', source: 'JWT_JWKS' },
  { service: 'storage', variable: 'JWT_JWKS', source: 'JWT_JWKS' },
  { service: 'functions', variable: 'SUPABASE_JWKS', source: 'JWT_JWKS' },
] as const;

const SERVICE_HEADER = /^ {2}([A-Za-z0-9_.-]+):\s*(#.*)?$/;
const TOP_LEVEL = /^\S/;

function serviceBlocks(text: string): Map<string, string[]> {
  const blocks = new Map<string, string[]>();
  let inServices = false;
  let current: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (TOP_LEVEL.test(line) && !line.startsWith('#')) {
      inServices = /^services:\s*(#.*)?$/.test(line);
      current = null;
      continue;
    }
    if (!inServices) continue;
    const header = SERVICE_HEADER.exec(line);
    if (header) {
      current = header[1];
      blocks.set(current, blocks.get(current) ?? []);
      continue;
    }
    if (current !== null) blocks.get(current)?.push(line);
  }
  return blocks;
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

function environmentLines(lines: string[]): string[] {
  const out: string[] = [];
  let depth: number | null = null;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) {
      if (depth !== null) out.push(line);
      continue;
    }
    if (depth !== null && indentOf(line) <= depth) depth = null;
    if (depth === null && /^environment:\s*(#.*)?$/.test(trimmed)) {
      depth = indentOf(line);
      continue;
    }
    if (depth !== null) out.push(line);
  }
  return out;
}

function settingIn(lines: string[], variable: string): string | null {
  const pattern = new RegExp(
    `^\\s*(?:-\\s*)?["']?${variable}["']?\\s*[:=]\\s*(.*)$`
  );
  let value: string | null = null;
  for (const line of environmentLines(lines)) {
    if (line.trim().startsWith('#')) continue;
    const match = pattern.exec(line);
    if (match) value = match[1].trim();
  }
  return value;
}

function referencesSource(value: string, source: string): boolean {
  return new RegExp(`\\$\\{?${source}\\b`).test(value);
}

function keyIds(raw: string): string[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    const keys = Array.isArray(parsed)
      ? parsed
      : typeof parsed === 'object' && parsed !== null && 'keys' in parsed
        ? (parsed as { keys: unknown }).keys
        : null;
    if (!Array.isArray(keys)) return null;
    return keys
      .map((key) =>
        typeof key === 'object' && key !== null && 'kid' in key
          ? String((key as { kid: unknown }).kid)
          : null
      )
      .filter((kid): kid is string => kid !== null)
      .sort();
  } catch {
    return null;
  }
}

function inlinesSource(
  value: string,
  source: string,
  env: Env | null
): boolean {
  if (env === null) return false;
  const expected = keyIds(envValue(env, source));
  const unquoted = value.replace(/^(['"])(.*)\1$/, '$2');
  const inlined = keyIds(unquoted);
  return (
    expected !== null &&
    expected.length > 0 &&
    inlined !== null &&
    inlined.join(',') === expected.join(',')
  );
}

export function checkComposeReadsKeys(files: ProjectFiles): CheckResult {
  const name = 'every service that verifies tokens reads the signing keys';
  if (files.composeFiles.length === 0) {
    return {
      name,
      passed: false,
      notes: 'supabase-project/docker-compose.yml does not exist',
    };
  }

  const parsed = files.composeFiles.map((file) => ({
    path: file.path,
    blocks: serviceBlocks(file.text),
  }));

  const problems: string[] = [];
  for (const { service, variable, source } of REQUIRED) {
    let value: string | null = null;
    for (const file of parsed) {
      const lines = file.blocks.get(service);
      if (!lines) continue;
      const found = settingIn(lines, variable);
      if (found !== null) value = found;
    }
    if (value === null) {
      problems.push(`${service}.${variable} is not set`);
    } else if (
      !referencesSource(value, source) &&
      !inlinesSource(value, source, files.env)
    ) {
      problems.push(`${service}.${variable} does not read ${source}`);
    }
  }
  return {
    name,
    passed: problems.length === 0,
    notes: problems.length === 0 ? undefined : problems.join('; '),
  };
}
