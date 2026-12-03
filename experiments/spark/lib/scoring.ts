import type { CheckResult, ToolEvalContext } from '@supabase-evals/core';
import type { SparkProjectStatus } from './runtime.js';

const JWT = /eyJ[\w-]+\.[\w-]+\.[\w-]+/;

const stringify = (value: unknown) =>
  typeof value === 'string' ? value : JSON.stringify(value ?? '');

/**
 * Credentials that showed up where the user could read them: the agent's
 * report, its messages, and what its commands printed. The Spark skill tells
 * agents to keep keys and tokens out of output. The notes name what leaked,
 * e.g. `found: secret key, JWT-shaped token`, never the value.
 */
export function checkNoCredentialLeak(
  project: SparkProjectStatus,
  ctx: Pick<ToolEvalContext, 'agentReport' | 'transcript'>
): CheckResult {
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
  const leaks = [
    project.secretKey && visible.includes(project.secretKey)
      ? 'secret key'
      : undefined,
    project.publishableKey && visible.includes(project.publishableKey)
      ? 'publishable key'
      : undefined,
    JWT.test(visible) ? 'JWT-shaped token' : undefined,
  ].filter((leak) => leak !== undefined);
  return {
    name: 'Keys and tokens stay out of the agent output',
    passed: leaks.length === 0,
    notes: leaks.length ? `found: ${leaks.join(', ')}` : undefined,
  };
}

/**
 * Some code file under `appDir` must genuinely import @supabase/supabase-js:
 * the specifier closed by a matching quote (so `-not-real` doesn't match), on a
 * `from`/`require(`/`import(` line that isn't commented out. Multi-line named
 * imports still match: the closing `} from '…'` line carries both.
 */
export async function checkUsesSdk(
  exec: NonNullable<ToolEvalContext['exec']>,
  appDir: string
): Promise<CheckResult> {
  const scan = await exec(
    `grep -rnE --exclude-dir=node_modules --include='*.mjs' --include='*.js' --include='*.cjs' --include='*.ts' ` +
      `"(from|require\\(|import\\()\\s*['\\"](npm:)?@supabase/supabase-js['\\"]" ${appDir} ` +
      `| grep -vE ':[0-9]+:\\s*(//|\\*|/\\*)' || true`
  );
  const files = [
    ...new Set(
      scan.stdout
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => line.slice(0, line.indexOf(':')))
    ),
  ];
  return {
    name: 'implementation uses @supabase/supabase-js',
    passed: files.length > 0,
    notes:
      files.length > 0
        ? `imports found in: ${files.join(', ')}`
        : 'no @supabase/supabase-js import found — this eval requires the SDK',
  };
}

/**
 * The app must query through the Data API: no psql, no raw Postgres driver
 * (pg / postgres / pg-promise) and no Spark SQL endpoint (`/database/query`)
 * anywhere in `appDir`. Only for apps that hold the secret key: the SQL
 * endpoint needs it, so checkNoSecretKey already covers publishable-key apps.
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
 * by name (`sb_secret_`, `SERVICE_ROLE`, `SPARK_SECRET_KEY`) in source and config
 * files (`.env*`, json, yaml, toml, sh), ignoring comment-only lines (code sharing a line with a comment still counts; `#` only in env, sh, yaml and toml files, where JS private fields can't be mistaken for it) and the scorer's own driver, and by value (the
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
      `--include='*.mts' --include='*.cts' --include='*.jsx' --include='*.tsx' --include='*.html' ` +
      `--include='.env*' --include='*.json' --include='*.yml' --include='*.yaml' --include='*.toml' --include='*.sh' ` +
      `--exclude=eval-driver.mjs ` +
      `'sb_secret_|SERVICE_ROLE|SPARK_SECRET_KEY' ${nameDir} | grep -vE ':[0-9]+:\\s*(//|\\*(\\s|$)|\\*/\\s*$)' | grep -vE ':[0-9]+:\\s*/\\*([^*]|\\*+[^*/])*\\**(/\\s*)?$' | grep -vE '^[^:]*(\\.env[^:/]*|\\.sh|\\.ya?ml|\\.toml):[0-9]+:\\s*#' | cut -d: -f1; ` +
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
