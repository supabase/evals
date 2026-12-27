import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Hosted database linter rules, copied verbatim from supabase/splinter@cc529aa
 * (lints/*.sql) so names, levels, details and cache keys match the hosted
 * advisors. To add a rule, copy its file into ./splinter.
 *
 * rls_disabled_in_public (0013) is not here: debugging.ts has its own version,
 * which also flags tables the API roles have no grants on. Splinter's does not,
 * so swapping it would drop the lint from existing evals.
 */
const SPLINTER_DIR = join(dirname(fileURLToPath(import.meta.url)), 'splinter');

// Each file is `create view lint."<rule>" as <select>`. Run the select alone,
// so linting leaves nothing behind in the project's schema.
const VIEW_HEADER = /^\s*create view lint\."[^"]+" as\s/i;

const LINT_QUERIES = readdirSync(SPLINTER_DIR)
  .filter((file) => file.endsWith('.sql'))
  .sort()
  .map((file) => {
    const sql = readFileSync(join(SPLINTER_DIR, file), 'utf-8');
    if (!VIEW_HEADER.test(sql)) {
      throw new Error(`Unexpected splinter lint format: ${file}`);
    }
    return sql.replace(VIEW_HEADER, '').trim().replace(/;$/, '');
  });

const ALL_LINTS = LINT_QUERIES.map((query) => `(${query}\n)`).join(
  '\nUNION ALL\n'
);

export function advisorLintsSql(category: 'SECURITY' | 'PERFORMANCE'): string {
  return `
SELECT * FROM (
${ALL_LINTS}
) AS lints
WHERE categories @> ARRAY['${category}']
ORDER BY name, cache_key`;
}
