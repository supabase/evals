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
    }
  | { ok: false; failure: string };

export async function prepareRunner(ctx: Exec): Promise<Runner> {
  const probeDir = `/tmp/convert-eval-${randomUUID().slice(0, 8)}`;
  const installError = await install(ctx, probeDir);
  if (installError) return { ok: false, failure: installError };
  let env: Record<string, string>;
  try {
    const stack = await readStack(ctx);
    env = {
      EVAL_API_URL: stack.apiUrl,
      EVAL_ADMIN_KEY: stack.adminKey,
      EVAL_CLIENT_KEY: stack.clientKey,
      EVAL_MAILPIT_URL: await readMailpit(ctx),
    };
  } catch (error) {
    return { ok: false, failure: messageOf(error) };
  }
  let count = 0;
  return {
    ok: true,
    run: async <T>(script: string, timeoutSeconds: number): Promise<T> => {
      count += 1;
      const vars = Object.entries({
        ...env,
        EVAL_RUN_ID: randomUUID().slice(0, 8),
      })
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
  const failed = !runner.ok && runner.failure.startsWith('npm');
  const lost = !runner.ok && !failed;
  return {
    name: INSTALLED_CHECK,
    passed: runner.ok,
    notes: runner.ok
      ? 'npm ci in the workspace and the pinned scorer client both installed'
      : lost
        ? `the scorer could not read the stack: ${runner.failure}`
        : `${runner.failure}. Scoring needs the npm registry, so read this as a lost run unless the agent changed the lockfile`,
  };
}

async function install(ctx: Exec, probeDir: string): Promise<string> {
  const app = await ctx.exec('npm ci --no-audit --no-fund --silent', {
    timeoutMs: 300_000,
  });
  if (app.exitCode !== 0) {
    return `npm ci in the workspace failed: ${errorLine(`${app.stderr ?? ''}\n${app.stdout ?? ''}`)}`;
  }
  const own = await ctx.exec(
    `mkdir -p ${probeDir} && cd ${probeDir} && npm init -y >/dev/null && npm install --no-audit --no-fund --silent @supabase/supabase-js@${PROBE_CLIENT_VERSION}`,
    { timeoutMs: 300_000 }
  );
  if (own.exitCode !== 0) {
    return `npm install of the scorer's own client failed: ${errorLine(`${own.stderr ?? ''}\n${own.stdout ?? ''}`)}`;
  }
  return '';
}

async function readMailpit(ctx: Exec): Promise<string> {
  const result = await ctx.exec('supabase status -o json 2>/dev/null');
  const out = result.stdout ?? '';
  try {
    const parsed = JSON.parse(
      out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)
    );
    return (
      parsed.MAILPIT_URL || parsed.INBUCKET_URL || 'http://127.0.0.1:54324'
    );
  } catch {
    return 'http://127.0.0.1:54324';
  }
}
