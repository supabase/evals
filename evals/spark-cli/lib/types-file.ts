import ts from 'typescript';

/** table name to the column names of its `Row` type */
export type TableRows = Map<string, string[]>;

const nameOf = (name: ts.PropertyName | undefined): string | undefined =>
  name !== undefined &&
  (ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNoSubstitutionTemplateLiteral(name))
    ? name.text
    : undefined;

function membersOf(type: ts.TypeNode | undefined): readonly ts.TypeElement[] {
  return type !== undefined && ts.isTypeLiteralNode(type) ? type.members : [];
}

function child(
  members: readonly ts.TypeElement[],
  name: string
): ts.TypeNode | undefined {
  for (const member of members) {
    if (ts.isPropertySignature(member) && nameOf(member.name) === name) {
      return member.type;
    }
  }
  return undefined;
}

/**
 * The tables of an exported `Database` type, with their `Row` columns, read
 * from the syntax tree: `Database['public']['Tables'][table]['Row']`. Comments,
 * strings and unrelated declarations cannot satisfy it. Returns an empty map
 * when the file has no exported `Database` with a `public.Tables` literal.
 */
export function databaseRows(source: string, schema = 'public'): TableRows {
  const file = ts.createSourceFile(
    'database.ts',
    source,
    ts.ScriptTarget.Latest,
    true
  );
  const rows: TableRows = new Map();
  for (const statement of file.statements) {
    let root: readonly ts.TypeElement[] | undefined;
    const exported = ts
      .getModifiers(statement as ts.HasModifiers)
      ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
    if (!exported) continue;
    if (
      ts.isTypeAliasDeclaration(statement) &&
      statement.name.text === 'Database'
    ) {
      root = membersOf(statement.type);
    } else if (
      ts.isInterfaceDeclaration(statement) &&
      statement.name.text === 'Database'
    ) {
      root = statement.members;
    }
    if (!root) continue;
    const tables = membersOf(child(membersOf(child(root, schema)), 'Tables'));
    for (const table of tables) {
      const tableName = ts.isPropertySignature(table)
        ? nameOf(table.name)
        : undefined;
      if (!tableName || !ts.isPropertySignature(table)) continue;
      const row = membersOf(child(membersOf(table.type), 'Row'));
      rows.set(
        tableName,
        row
          .map((member) =>
            ts.isPropertySignature(member) ? nameOf(member.name) : undefined
          )
          .filter((name): name is string => name !== undefined)
      );
    }
  }
  return rows;
}

/** The expected columns missing from the `Row` type of each table (an absent table misses all of its columns). */
export function missingColumns(
  rows: TableRows,
  expected: Record<string, readonly string[]>
): string[] {
  return Object.entries(expected).flatMap(([table, columns]) => {
    const have = rows.get(table);
    return columns
      .filter((column) => !have?.includes(column))
      .map((column) => `${table}.${column}`);
  });
}
