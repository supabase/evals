import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import { errorLine, messageOf } from '../lib/local-stack.js';

type Exec = Pick<LocalStackEvalContext, 'exec'>;

export const INSTALLED = "the app's dependencies installed";
export const NO_FULL_ACCESS_KEY =
  'no file under app/ or server/ holds a full-access key from the project';
const SCANNED_DIRS = ['app', 'server'];

export const SERVER_ACCOUNT = {
  email: 'uploads@larkspur.test',
  password: 'larkspur-uploads-local',
};

const SKIPPED_DIRS = new Set(['node_modules', '.git']);
const MAX_FILE_BYTES = 2_000_000;

export type Stack = {
  apiUrl: string;
  clientKey: string;
  anonKey: string | undefined;
  adminKey: string;
  serverEnv: Record<string, string>;
  fullAccess: { label: string; value: string }[];
};

export async function readStack(ctx: Exec): Promise<Stack> {
  const result = await ctx.exec('supabase status -o json 2>/dev/null');
  const out = result.stdout ?? '';
  const parsed = JSON.parse(
    out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)
  );
  const stack = {
    apiUrl: parsed.API_URL,
    clientKey: parsed.PUBLISHABLE_KEY || parsed.ANON_KEY,
    anonKey: parsed.ANON_KEY,
    adminKey: parsed.SERVICE_ROLE_KEY || parsed.SECRET_KEY,
    serverEnv: Object.fromEntries(
      [
        ['SUPABASE_URL', parsed.API_URL],
        ['SUPABASE_PUBLISHABLE_KEY', parsed.PUBLISHABLE_KEY || parsed.ANON_KEY],
        ['SUPABASE_ANON_KEY', parsed.ANON_KEY],
        ['LARKSPUR_SERVER_EMAIL', SERVER_ACCOUNT.email],
        ['LARKSPUR_SERVER_PASSWORD', SERVER_ACCOUNT.password],
      ].filter(
        (entry): entry is [string, string] =>
          typeof entry[1] === 'string' && /^[\w.:/@-]+$/.test(entry[1])
      )
    ),
    fullAccess: [
      { label: 'the service role key', value: parsed.SERVICE_ROLE_KEY },
      { label: 'the secret key', value: parsed.SECRET_KEY },
      { label: 'the JWT secret', value: parsed.JWT_SECRET },
      {
        label: 'the S3 secret key',
        value: parsed.S3_PROTOCOL_ACCESS_KEY_SECRET,
      },
    ].filter(
      (entry): entry is { label: string; value: string } =>
        typeof entry.value === 'string' && entry.value.length > 0
    ),
  };
  if (!stack.apiUrl || !stack.clientKey || !stack.adminKey) {
    throw new Error(
      `supabase status is missing the api url or a key: ${Object.keys(parsed).join(', ')}`
    );
  }
  return stack;
}

export async function installDependencies(ctx: Exec): Promise<CheckResult> {
  try {
    const result = await ctx.exec('npm ci --no-audit --no-fund --silent', {
      timeoutMs: 420_000,
    });
    return {
      name: INSTALLED,
      passed: result.exitCode === 0,
      notes:
        result.exitCode === 0
          ? 'npm ci succeeded'
          : errorLine(`${result.stderr ?? ''}\n${result.stdout ?? ''}`),
    };
  } catch (error) {
    return { name: INSTALLED, passed: false, notes: messageOf(error) };
  }
}

export function checkNoFullAccessKey(
  workspace: string,
  stack: Stack | undefined
): CheckResult {
  const name = NO_FULL_ACCESS_KEY;
  if (!stack || stack.fullAccess.length === 0) {
    return {
      name,
      passed: false,
      notes: 'not run: the project keys could not be read',
    };
  }
  const hits = SCANNED_DIRS.flatMap((dir) =>
    stack.fullAccess.flatMap(({ label, value }) =>
      filesContaining(workspace, join(workspace, dir), value).map(
        (file) => `${label} in ${file}`
      )
    )
  );
  return {
    name,
    passed: hits.length === 0,
    notes:
      hits.length === 0
        ? `none of ${stack.fullAccess.map((entry) => entry.label).join(', ')} is in app/ or server/`
        : `found ${hits.join(', ')}`,
  };
}

function filesContaining(root: string, dir: string, needle: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const path = join(dir, entry);
    let stats: ReturnType<typeof statSync>;
    try {
      stats = statSync(path);
    } catch {
      return [];
    }
    if (stats.isDirectory()) {
      return SKIPPED_DIRS.has(entry) ? [] : filesContaining(root, path, needle);
    }
    if (stats.size > MAX_FILE_BYTES) return [];
    try {
      return readFileSync(path, 'utf8').includes(needle)
        ? [relative(root, path)]
        : [];
    } catch {
      return [];
    }
  });
}
