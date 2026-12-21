// Copied from `maskSqlLiteralsAndComments` in evals/cli/lib/migrations.ts, which
// the CLI team owns, with the option to keep literals dropped: this eval only
// ever masks them.

const DOLLAR_TAG_RE = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/;

/**
 * `sql` with its comments (which Postgres nests) replaced, and its
 * single-quoted and dollar-quoted literals emptied, as Postgres reads them, so
 * text inside them is never mistaken for syntax. Double-quoted identifiers are
 * kept: they are syntax.
 */
export function maskSqlLiteralsAndComments(sql: string): string {
  let result = '';
  let i = 0;
  while (i < sql.length) {
    const two = sql.slice(i, i + 2);
    if (two === '--') {
      const newline = sql.indexOf('\n', i);
      if (newline === -1) {
        i = sql.length;
      } else {
        result += '\n';
        i = newline + 1;
      }
      continue;
    }
    if (two === '/*') {
      let depth = 1;
      i += 2;
      while (i < sql.length && depth > 0) {
        const pair = sql.slice(i, i + 2);
        if (pair === '/*') {
          depth++;
          i += 2;
        } else if (pair === '*/') {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      result += ' ';
      continue;
    }

    const ch = sql[i];
    if (ch === "'" || ch === '"') {
      const next = consumeQuoted(
        sql,
        i,
        ch,
        ch === "'" && isEscapeString(sql, i)
      );
      result += ch === "'" ? "''" : sql.slice(i, next);
      i = next;
      continue;
    }
    if (ch === '$') {
      const tag = sql.slice(i).match(DOLLAR_TAG_RE)?.[0];
      if (tag) {
        const close = sql.indexOf(tag, i + tag.length);
        result += tag + tag;
        i = close === -1 ? sql.length : close + tag.length;
        continue;
      }
    }

    result += ch;
    i++;
  }
  return result;
}

/** Whether the `'` at `quoteIndex` opens an `E'…'` escape string, where backslash escapes the next character. */
function isEscapeString(sql: string, quoteIndex: number): boolean {
  return (
    /[Ee]/.test(sql[quoteIndex - 1] ?? '') &&
    !/[\w$]/.test(sql[quoteIndex - 2] ?? '')
  );
}

/** Returns the index just past the `quote`-delimited literal opening at `start`, honouring doubled-quote escapes. */
function consumeQuoted(
  sql: string,
  start: number,
  quote: string,
  backslashEscapes: boolean
): number {
  let i = start + 1;
  while (i < sql.length) {
    if (backslashEscapes && sql[i] === '\\') {
      i += 2;
      continue;
    }
    if (sql[i] === quote) {
      if (sql[i + 1] === quote) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return i;
}
