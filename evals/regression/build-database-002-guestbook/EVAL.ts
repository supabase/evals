import type {
  CheckResult,
  ToolEvalContext,
  ToolScorer,
} from '@supabase-evals/core';
import { type ParseResult, SqlError, parse } from 'libpg-query';

const scorer: ToolScorer = async ({ exec, judge }) => {
  if (!exec) throw new Error('This eval requires a sandboxed agent');

  const files = await readSchemaFiles(exec);
  const tables = [];
  for (const sql of files) {
    tables.push(...(await declaredTables(sql)));
  }

  const hasTables = tables.length > 0;
  const guestbook = hasTables
    ? await judge({
        input: JSON.stringify(tables),
        rubric: guestbookRubric,
      })
    : undefined;

  const checks: CheckResult[] = [
    {
      name: 'SQL in supabase/schemas declares at least one table',
      passed: hasTables,
      notes:
        files.length === 0
          ? 'No SQL files found under supabase/schemas.'
          : undefined,
    },
    {
      name: 'The declared tables store guestbook names and messages',
      passed: guestbook?.passed ?? false,
      notes: hasTables ? undefined : 'No table declarations to evaluate.',
      judgeNotes: guestbook?.notes,
    },
  ];

  return { passed: checks.every((check) => check.passed), checks };
};

export default scorer;

const guestbookRubric =
  'Do these table declarations store guestbook entries with a visitor name and a message? Accept equivalent names and normalized designs. Fail if only unrelated tables are declared.';

async function readSchemaFiles(exec: NonNullable<ToolEvalContext['exec']>) {
  // Separate files with NUL so a comment in one file cannot hide SQL in another.
  const result = await exec(
    String.raw`find . -name node_modules -prune -o \
      -type f -path '*/supabase/schemas/*.sql' \
      -exec cat {} \; -exec printf '\0' \;`
  );
  if (result.exitCode !== 0) throw new Error(result.stderr);

  return result.stdout.split('\0').filter((sql) => sql.trim());
}

async function declaredTables(sql: string) {
  let parsed: ParseResult;
  try {
    parsed = await parse(sql);
  } catch (error) {
    if (error instanceof SqlError) return [];
    throw error;
  }

  const tables = [];
  for (const { stmt } of parsed.stmts ?? []) {
    if (!stmt || !('CreateStmt' in stmt)) continue;
    const { relation, tableElts } = stmt.CreateStmt;
    const columns = [];
    for (const element of tableElts ?? []) {
      if ('ColumnDef' in element) columns.push(element.ColumnDef.colname);
    }
    tables.push({ table: relation?.relname, columns });
  }
  return tables;
}
