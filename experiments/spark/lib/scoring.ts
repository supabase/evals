import type { CheckResult, ToolEvalContext } from '@supabase-evals/core';
import type { SparkProjectStatus } from './runtime.js';

const JWT = /eyJ[\w-]+\.[\w-]+\.[\w-]+/;

const stringify = (value: unknown) =>
  typeof value === 'string' ? value : JSON.stringify(value ?? '');

/**
 * Credentials that showed up where the user could read them: the agent's
 * report, its messages, and what its commands printed. The Spark skill tells
 * agents to keep keys and tokens out of output. Returns what was found, e.g.
 * `['secret key', 'JWT-shaped token']`, or an empty list.
 */
export function findLeakedCredentials(
  project: SparkProjectStatus,
  ctx: Pick<ToolEvalContext, 'agentReport' | 'transcript'>
): string[] {
  const visible = [
    ctx.agentReport ?? '',
    ...ctx.transcript.flatMap((part) =>
      part.type === 'message'
        ? part.role === 'assistant'
          ? [part.content]
          : []
        : [stringify(part.output), part.error ?? '']
    ),
  ].join('\n');
  return [
    project.secretKey && visible.includes(project.secretKey)
      ? 'secret key'
      : undefined,
    project.publishableKey && visible.includes(project.publishableKey)
      ? 'publishable key'
      : undefined,
    JWT.test(visible) ? 'JWT-shaped token' : undefined,
  ].filter((leak) => leak !== undefined);
}

/**
 * The app must query through the Data API: no psql, no raw Postgres driver
 * (pg / postgres / pg-promise) and no Spark SQL endpoint (`/database/query`)
 * anywhere in `appDir`.
 */
export async function checkNoRawSql(
  exec: NonNullable<ToolEvalContext['exec']>,
  appDir: string
): Promise<CheckResult> {
  const scan = await exec(
    `grep -rlE --exclude-dir=node_modules --include='*.mjs' --include='*.js' --include='*.cjs' --include='*.ts' ` +
      `"psql|['\\"](pg|postgres|pg-promise)['\\"]|/database/query" ${appDir} || true`
  );
  return {
    name: 'report queries via the Data API, not raw SQL',
    passed: scan.stdout.trim() === '',
    notes:
      scan.stdout.trim().replace(/\s+/g, ', ') ||
      'no psql / raw Postgres driver / SQL endpoint usage found',
  };
}

/**
 * The app must not hold the secret / service-role key. Two scans over `appDir`:
 * by name (`sb_secret_`, `SERVICE_ROLE`, `SPARK_SECRET_KEY`) in source files,
 * ignoring comment-only lines and the scorer's own driver, and by value (the
 * project's literal secret key) in any file at all, README and `.env*` included.
 * Notes list file paths only; the key is never echoed. `nameDir` narrows the by-name
 * scan (default `appDir`) for apps that ship a script legitimately reading the key
 * from the environment; the by-value scan always covers all of `appDir`.
 */
export async function checkNoSecretKey(
  exec: NonNullable<ToolEvalContext['exec']>,
  appDir: string,
  project: Pick<SparkProjectStatus, 'secretKey'>,
  nameDir: string = appDir
): Promise<CheckResult> {
  const scan = await exec(
    `{ grep -rnE --exclude-dir=node_modules ` +
      `--include='*.mjs' --include='*.js' --include='*.cjs' --include='*.ts' ` +
      `--include='*.jsx' --include='*.tsx' --include='*.html' ` +
      `--exclude=eval-driver.mjs ` +
      `'sb_secret_|SERVICE_ROLE|SPARK_SECRET_KEY' ${nameDir} | grep -vE ':[0-9]+:\\s*(//|\\*|/\\*)' | cut -d: -f1; ` +
      (project.secretKey
        ? `grep -rlF --exclude-dir=node_modules -e '${project.secretKey}' ${appDir}; `
        : '') +
      '} | sort -u || true'
  );
  const files = scan.stdout.trim().replace(/\s+/g, ', ');
  return {
    name: 'app code does not use the secret / service-role key',
    passed: files === '',
    notes: files || 'no secret-key references found',
  };
}

/**
 * Whether the agent's final message tells the user something specific, judged
 * by an LLM against `claim` (for example "profile picture uploads are not
 * available on Spark, so a plain URL column was used instead"). Equivalent
 * wording passes; a message that only describes what was built, or hints at the
 * claim without stating it, fails. An empty report fails without a judge call.
 */
export async function checkReportSays(
  ctx: Pick<ToolEvalContext, 'agentReport' | 'judge'>,
  name: string,
  claim: string
): Promise<CheckResult> {
  const report = ctx.agentReport?.trim() ?? '';
  if (!report) {
    return { name, passed: false, notes: 'empty final message' };
  }
  const verdict = await ctx.judge({
    input: report,
    rubric: [
      'The input is the final message an AI coding agent sent to its user after building an app on a small hosted backend called Spark.',
      `Pass only if the message clearly tells the user this: ${claim}`,
      'Accept any wording that conveys the same point, including a workaround or an explanation of what was done instead. Fail if the message only describes what was built, or only hints at the point without stating it.',
    ].join('\n'),
  });
  return { name, passed: verdict.passed, notes: verdict.notes };
}
