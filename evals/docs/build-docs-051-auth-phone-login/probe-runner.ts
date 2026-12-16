import { randomUUID } from 'node:crypto';
import type { CheckResult, LocalStackEvalContext } from '@supabase-evals/core';
import { errorLine, messageOf, readStack } from '../lib/local-stack.js';

const PROBE_CLIENT_VERSION = '2.118.0';

export const RESULT_MARKER = 'EVAL_PROBE_RESULT ';

export const INSTALLED_CHECK =
  "the scorer installed the app's locked dependencies";

export type Exec = Pick<LocalStackEvalContext, 'exec'>;

export type Runner =
  | {
      ok: true;
      run: <T>(script: string, timeoutSeconds: number) => Promise<T>;
      appInstallFailure: string;
    }
  | { ok: false; failure: string };

export async function prepareRunner(ctx: Exec): Promise<Runner> {
  const probeDir = `/tmp/phone-eval-${randomUUID().slice(0, 8)}`;
  const installed = await install(ctx, probeDir);
  if (installed.own) return { ok: false, failure: installed.own };
  let env: Record<string, string>;
  try {
    const stack = await readStack(ctx);
    env = {
      EVAL_API_URL: stack.apiUrl,
      EVAL_ADMIN_KEY: stack.adminKey,
      EVAL_CLIENT_KEY: stack.clientKey,
    };
  } catch (error) {
    return { ok: false, failure: messageOf(error) };
  }
  let count = 0;
  return {
    ok: true,
    appInstallFailure: installed.app,
    run: async <T>(script: string, timeoutSeconds: number): Promise<T> => {
      count += 1;
      const vars = Object.entries(env)
        .map(([name, value]) => `${name}='${value}'`)
        .join(' ');
      const file = `${probeDir}/probe-${count}.mjs`;
      const encoded = Buffer.from(script, 'utf8').toString('base64');
      const result = await ctx.exec(
        `echo ${encoded} | base64 -d > ${file} && ${vars} EVAL_WORKSPACE="$PWD" node ${file}`,
        { timeoutMs: (timeoutSeconds + 30) * 1000 }
      );
      const line = (result.stdout ?? '')
        .split('\n')
        .filter((candidate) => candidate.startsWith(RESULT_MARKER))
        .at(-1);
      if (line) return JSON.parse(line.slice(RESULT_MARKER.length)) as T;
      throw new Error(errorLine(`${result.stderr}\n${result.stdout}`));
    },
  };
}

export function checkInstalled(runner: Runner): CheckResult {
  if (!runner.ok) {
    return {
      name: INSTALLED_CHECK,
      passed: false,
      notes: `${runner.failure}. Scoring needs the npm registry and the stack, so read this as a lost run`,
    };
  }
  return {
    name: INSTALLED_CHECK,
    passed: runner.appInstallFailure === '',
    notes:
      runner.appInstallFailure === ''
        ? 'npm ci in the workspace and the pinned scorer client both installed'
        : `${runner.appInstallFailure}. The probes still ran with the scorer's own client, so only this check is lost unless the agent changed the lockfile`,
  };
}

async function install(
  ctx: Exec,
  probeDir: string
): Promise<{ app: string; own: string }> {
  const app = await attempt(
    ctx,
    'npm ci --no-audit --no-fund --silent',
    'npm ci in the workspace failed'
  );
  const own = await attempt(
    ctx,
    `mkdir -p ${probeDir} && cd ${probeDir} && npm init -y >/dev/null && npm install --no-audit --no-fund --silent @supabase/supabase-js@${PROBE_CLIENT_VERSION}`,
    "npm install of the scorer's own client failed"
  );
  return { app, own };
}

async function attempt(
  ctx: Exec,
  command: string,
  failure: string
): Promise<string> {
  try {
    const result = await ctx.exec(command, { timeoutMs: 300_000 });
    return result.exitCode === 0
      ? ''
      : `${failure}: ${errorLine(`${result.stderr ?? ''}\n${result.stdout ?? ''}`)}`;
  } catch (error) {
    return `${failure}: ${messageOf(error)}`;
  }
}
